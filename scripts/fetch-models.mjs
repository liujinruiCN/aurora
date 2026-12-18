import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// dev 模型下载器：落 resources/models/（gitignore，用户数据目录是生产路径，不在此范围）
//
// 注意：whisper/TTS/ASR 条目与 src/main/services/models.ts 的 MODEL_CATALOG 保持一致
// （有意的小重复；脚本是纯 node 独立运行，不 import TS）。修改时请同步两处。
// OCR 语言包（ocr-lang-*）**仅**由本脚本管理：T5 OCR provider 直接读 <modelsDir>/tessdata，
// 不经过 ModelManager（其 ModelId/ModelKind 未包含 tessdata 语言包）。
// sha256 统一用 'bootstrap' 哨兵：首次成功下载/导入后学习实际 hash 并写入 .hashes.json，
// 运行侧 createModelManager 以该学习值为后续校验依据。
//
// 多文件归档（archive）条目（Plan 4 T8 ASR / Plan 5 T3 TTS）：下载 tar.bz2 →
// GNU tar `-xjf --strip-components=1` 解包到 <modelsDir>/<subdir>/；激活判定 =
// 目录内存在 *.onnx 且存在 tokens.txt。归档解包后保留的 sha 学习值为归档本身的 hash
// （后续重下校验用）。归档目标目录按条目 subdir 配置（sensevoice → sensevoice/、
// tts-melo → tts-zh/）。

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
  // MeloTTS 中英双语语音包（Plan 5 T3）：归档约 159MB，解包到 resources/models/tts-zh/，
  // 目录内 model.onnx + tokens.txt 齐备即激活（sherpa TTS 一次加载服务 zh/en/auto）。
  'tts-melo': {
    id: 'tts-melo',
    kind: 'tts',
    subdir: 'tts-zh',
    archive: true,
    fileName: 'model.onnx',
    urls: [
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-melo-tts-zh_en.tar.bz2',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-melo-tts-zh_en.tar.bz2'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 167006755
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
  },
  // SenseVoice 多语言（zh/en/ja/ko/yue）质量 ASR（Plan 4 T8）。
  // 归档含 model.onnx（fp32）+ model.int8.onnx + tokens.txt 等多文件，
  // 解包到 resources/models/sensevoice/（strip 顶层长目录名）。
  sensevoice: {
    id: 'sensevoice',
    kind: 'asr',
    subdir: 'sensevoice',
    archive: true,
    fileName: 'model.int8.onnx',
    urls: [
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 1047870769
  },
  // paraformer-zh：R4 标为**可选**（归档约 950MB），默认不下载；
  // 需要时显式 `node scripts/fetch-models.mjs paraformer-zh`。解包到 resources/models/paraformer-zh/。
  'paraformer-zh': {
    id: 'paraformer-zh',
    kind: 'asr',
    subdir: 'paraformer-zh',
    archive: true,
    optional: true,
    fileName: 'model.int8.onnx',
    urls: [
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-paraformer-zh-2024-03-09.tar.bz2',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-paraformer-zh-2024-03-09.tar.bz2'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 996591364
  },
  // Plan 6 T4（issue #9）说话人分离：pyannote 分段模型（tar.bz2 归档 ~6.6MB）→ diarize-seg/
  // 目录内 *.onnx 即激活（无 tokens.txt，kind=diarize 放宽激活口径）。
  'diarize-seg': {
    id: 'diarize-seg',
    kind: 'diarize',
    subdir: 'diarize-seg',
    archive: true,
    fileName: 'model.onnx',
    urls: [
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 6958444
  },
  // 3D-Speaker CAM++ 说话人嵌入（单文件 ~27MB，下载后重命名为 model.onnx 落 speaker-embed/；
  // 官方 release tag 拼写为 speaker-recongition-models）
  'speaker-embed': {
    id: 'speaker-embed',
    kind: 'diarize',
    subdir: 'speaker-embed',
    fileName: 'model.onnx',
    urls: [
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 28281165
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

/** 目录激活判定（ASR / TTS / 说话人分离通用）：
 *  - 常规目录资产：目录存在且含 *.onnx + tokens.txt（与 provider 口径一致）；
 *  - kind=diarize：pyannote/嵌入模型无 tokens.txt，含 *.onnx 即激活（Plan 6 T4）。 */
function isModelDirReady(dir, kind) {
  if (kind !== 'diarize' && !existsSync(join(dir, 'tokens.txt'))) return false
  try {
    return readdirSync(dir).some((file) => file.toLowerCase().endsWith('.onnx'))
  } catch {
    return false
  }
}

/** 多文件归档下载：tar.bz2 → -xjf --strip-components=1 解包 → 目录原子替换 */
async function fetchArchive(entry, cache) {
  const targetDir = join(modelsDir, entry.subdir)
  if (isModelDirReady(targetDir, entry.kind)) {
    console.log(`${entry.id}: already present at ${targetDir}`)
    return
  }
  const archivePath = join(modelsDir, `${entry.id}.tar.bz2`)
  const partPath = `${archivePath}.part`
  let actualSha
  const reuse = existsSync(archivePath)
  if (reuse) {
    console.log('archive already present, hashing', archivePath)
    actualSha = await hashFile(archivePath)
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
    renameSync(partPath, archivePath)
  }
  // 解包到 staging，校验后再原子替换目标目录（半途失败不污染已有资产）。
  // Windows 下以 modelsDir 为 cwd + 相对路径：GNU tar 会把 `C:\...` 绝对路径
  // 误判为远程主机（Cannot connect to C:）。
  const stagingDir = join(modelsDir, `.staging-${entry.id}`)
  rmSync(stagingDir, { recursive: true, force: true })
  mkdirSync(stagingDir, { recursive: true })
  console.log('extracting', archivePath, '->', stagingDir)
  try {
    execFileSync(
      'tar',
      ['-xjf', `${entry.id}.tar.bz2`, '-C', `.staging-${entry.id}`, '--strip-components=1'],
      { cwd: modelsDir, stdio: 'inherit' }
    )
  } catch (err) {
    console.error(`tar extraction failed for ${entry.id}:`, err?.message ?? 'unknown')
    process.exit(1)
  }
  if (!isModelDirReady(stagingDir, entry.kind)) {
    console.error(`extracted archive for ${entry.id} is missing *.onnx or tokens.txt`)
    process.exit(1)
  }
  rmSync(targetDir, { recursive: true, force: true })
  renameSync(stagingDir, targetDir)
  rmSync(archivePath, { force: true })
  if (entry.sha256 === BOOTSTRAP_SHA256 && cache[entry.id] !== actualSha) {
    cache[entry.id] = actualSha
    saveCache(cache)
    console.log(`learned sha256 for ${entry.id} -> ${HASH_CACHE_FILE}`)
  }
  console.log(`${entry.id}: ${targetDir}`)
  console.log(`  archive sha256=${actualSha} (archive removed after extraction)`)
}

const id = process.argv[2] ?? 'whisper-base'
const entry = CATALOG[id]
if (!entry) {
  console.error(`unknown model: ${id}`)
  console.error(`available: ${Object.keys(CATALOG).join(', ')}`)
  process.exit(1)
}

mkdirSync(modelsDir, { recursive: true })
const cache = loadCache()

if (entry.archive) {
  if (entry.optional) {
    console.log(`${entry.id}: optional model (R4), downloading because explicitly requested`)
  }
  await fetchArchive(entry, cache)
  process.exit(0)
}

// OCR 语言包落在 <modelsDir>/tessdata/，其余模型平铺在 modelsDir
const targetDir = entry.subdir ? join(modelsDir, entry.subdir) : modelsDir
mkdirSync(targetDir, { recursive: true })
const finalPath = join(targetDir, entry.fileName)
const partPath = `${finalPath}.part`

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
