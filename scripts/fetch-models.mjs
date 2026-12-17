import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// dev 模型下载器：落 resources/models/（gitignore，用户数据目录是生产路径，不在此范围）
//
// 注意：whisper/TTS 条目与 src/main/services/models.ts 的 MODEL_CATALOG 保持一致（有意的小重复；
// 脚本是纯 node 独立运行，不 import TS）。修改时请同步两处。
// OCR 语言包（ocr-lang-*）**仅**由本脚本管理：T5 OCR provider 直接读 <modelsDir>/tessdata，
// 不经过 ModelManager（其 ModelId/ModelKind 未包含 tessdata 语言包）。
// sha256 统一用 'bootstrap' 哨兵：首次成功下载/导入后学习实际 hash 并写入 .hashes.json，
// 运行侧 createModelManager 以该学习值为后续校验依据。

const BOOTSTRAP_SHA256 = 'bootstrap'
const HASH_CACHE_FILE = '.hashes.json'

const CATALOG = {
  'whisper-base': {
    id: 'whisper-base',
    kind: 'whisper',
    fileName: 'ggml-base.bin',
    urls: [
      'https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 147951465
  },
  'vits-zh': {
    id: 'vits-zh',
    kind: 'tts',
    fileName: 'vits-zh-hf-fanchen-C.onnx',
    urls: [
      'https://hf-mirror.com/csukuangfj/vits-zh-hf-fanchen-C/resolve/main/vits-zh-hf-fanchen-C.onnx',
      'https://huggingface.co/csukuangfj/vits-zh-hf-fanchen-C/resolve/main/vits-zh-hf-fanchen-C.onnx'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 121266652
  },
  'vits-en': {
    id: 'vits-en',
    kind: 'tts',
    fileName: 'en_US-lessac-medium.onnx',
    urls: [
      'https://hf-mirror.com/csukuangfj/vits-piper-en_US-lessac-medium/resolve/main/en_US-lessac-medium.onnx',
      'https://huggingface.co/csukuangfj/vits-piper-en_US-lessac-medium/resolve/main/en_US-lessac-medium.onnx'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 63201425
  },
  // tessdata_fast（LSTM，体积小、精度略低于 best）→ resources/models/tessdata/
  'ocr-lang-eng': {
    id: 'ocr-lang-eng',
    kind: 'ocr',
    subdir: 'tessdata',
    fileName: 'eng.traineddata',
    urls: [
      'https://ghproxy.net/https://github.com/tesseract-ocr/tessdata_fast/raw/main/eng.traineddata',
      'https://github.com/tesseract-ocr/tessdata_fast/raw/main/eng.traineddata'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 4113088
  },
  'ocr-lang-chi_sim': {
    id: 'ocr-lang-chi_sim',
    kind: 'ocr',
    subdir: 'tessdata',
    fileName: 'chi_sim.traineddata',
    urls: [
      'https://ghproxy.net/https://github.com/tesseract-ocr/tessdata_fast/raw/main/chi_sim.traineddata',
      'https://github.com/tesseract-ocr/tessdata_fast/raw/main/chi_sim.traineddata'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 2469156
  }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const modelsDir = join(root, 'resources', 'models')

function hashFile(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })
}

function loadCache() {
  try {
    const parsed = JSON.parse(readFileSync(join(modelsDir, HASH_CACHE_FILE), 'utf8'))
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {
    // 缺失或损坏 → 空缓存
  }
  return {}
}

function saveCache(cache) {
  writeFileSync(join(modelsDir, HASH_CACHE_FILE), `${JSON.stringify(cache, null, 2)}\n`, 'utf8')
}

const id = process.argv[2] ?? 'whisper-base'
const entry = CATALOG[id]
if (!entry) {
  console.error(`unknown model: ${id}`)
  console.error(`available: ${Object.keys(CATALOG).join(', ')}`)
  process.exit(1)
}

mkdirSync(modelsDir, { recursive: true })
// OCR 语言包落在 <modelsDir>/tessdata/，其余模型平铺在 modelsDir
const targetDir = entry.subdir ? join(modelsDir, entry.subdir) : modelsDir
mkdirSync(targetDir, { recursive: true })
const finalPath = join(targetDir, entry.fileName)
const partPath = `${finalPath}.part`
const cache = loadCache()

let actualSha
if (existsSync(finalPath)) {
  // 已存在（如控制器预取）→ 只做 hash 学习，不走网络
  console.log('model already present, hashing', finalPath)
  actualSha = await hashFile(finalPath)
} else {
  let downloaded = false
  let lastError = null
  for (const url of entry.urls) {
    console.log('downloading', url)
    try {
      execFileSync('curl', ['-fL', '--retry', '2', '--max-time', '3600', '-o', partPath, url], {
        stdio: 'inherit'
      })
      downloaded = true
      break
    } catch (err) {
      lastError = err
      console.warn('source failed, trying next:', url)
      rmSync(partPath, { force: true })
    }
  }
  if (!downloaded) {
    console.error(`all sources failed for ${entry.id}:`, lastError?.message ?? 'unknown')
    process.exit(1)
  }
  console.log('hashing', partPath)
  actualSha = await hashFile(partPath)
  const knownSha = entry.sha256 === BOOTSTRAP_SHA256 ? (cache[entry.id] ?? null) : entry.sha256
  if (knownSha !== null && actualSha !== knownSha) {
    rmSync(partPath, { force: true })
    console.error(`sha256 mismatch for ${entry.id}: expected ${knownSha}, got ${actualSha}`)
    process.exit(1)
  }
  renameSync(partPath, finalPath)
}

const expectedSha = entry.sha256 === BOOTSTRAP_SHA256 ? (cache[entry.id] ?? null) : entry.sha256
if (expectedSha !== null && actualSha !== expectedSha) {
  console.error(`sha256 mismatch for existing file: expected ${expectedSha}, got ${actualSha}`)
  console.error(`delete ${finalPath} and re-run to re-download`)
  process.exit(1)
}
if (entry.sha256 === BOOTSTRAP_SHA256 && cache[entry.id] !== actualSha) {
  cache[entry.id] = actualSha
  saveCache(cache)
  console.log(`learned sha256 for ${entry.id} -> ${HASH_CACHE_FILE}`)
}

const size = statSync(finalPath).size
console.log(`${entry.id}: ${finalPath}`)
console.log(`  size=${size} bytes  sha256=${actualSha}`)
