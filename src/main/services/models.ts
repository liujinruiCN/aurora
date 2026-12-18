import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { get as httpGet, type IncomingMessage } from 'node:http'
import { get as httpsGet } from 'node:https'
import { basename, dirname, join, relative } from 'node:path'
import { promisify } from 'node:util'
import { MODEL_CATALOG_META, type ModelId, type ModelKind, type ModelStatus } from '@shared/models'

export type { ModelId, ModelKind, ModelStatus } from '@shared/models'

/** catalog sha256 为哨兵时，首次成功下载/导入后学习实际 hash 并落盘 .hashes.json */
export const BOOTSTRAP_SHA256 = 'bootstrap'

export interface ModelEntry {
  id: ModelId
  kind: ModelKind
  fileName: string
  urls: string[]
  /** 64 hex 或 BOOTSTRAP_SHA256 哨兵 */
  sha256: string
  bytes: number
  /** 多文件归档模型：archive=true 时 tar.bz2 解包落盘目录名（modelsDir 下）；
   *  单文件条目带 dirName 时直接落盘 `<modelsDir>/<dirName>/<fileName>`（Plan 6 T4） */
  dirName?: string
  /** tar.bz2 归档资产（下载压缩包 → strip 解包到 dirName/） */
  archive?: boolean
  /** R4 可选模型（体积大，UI 标注「可选」） */
  optional?: boolean
}

/** 下载源与校验（元数据 fileName/bytes 与渲染进程共享，见 MODEL_CATALOG_META） */
const CATALOG_SOURCES: Record<ModelId, { urls: string[]; sha256: string }> = {
  'whisper-base': {
    urls: [
      'https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin'
    ],
    sha256: BOOTSTRAP_SHA256
  },
  // Plan 5 T3（I1）：MeloTTS zh+en 语音包（多文件 tar.bz2 归档，sha 学习值为归档 hash）。
  // 解包到 <modelsDir>/tts-zh/（archiveDir 按条目配置；sensevoice → sensevoice/、
  // tts-melo → tts-zh/），激活判定同目录探测（*.onnx + tokens.txt），一次下载服务中英两语。
  'tts-melo': {
    urls: [
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-melo-tts-zh_en.tar.bz2',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-melo-tts-zh_en.tar.bz2'
    ],
    sha256: BOOTSTRAP_SHA256
  },
  // Plan 4 T8：sherpa 质量 ASR（多文件 tar.bz2 归档，sha 学习值为**归档** hash）
  sensevoice: {
    urls: [
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2'
    ],
    sha256: BOOTSTRAP_SHA256
  },
  // R4 可选：~950MB，按需下载
  'paraformer-zh': {
    urls: [
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-paraformer-zh-2024-03-09.tar.bz2',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-paraformer-zh-2024-03-09.tar.bz2'
    ],
    sha256: BOOTSTRAP_SHA256
  },
  // Plan 6 T4（issue #9）说话人分离：pyannote 分段归档（~6.6MB）
  'diarize-seg': {
    urls: [
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2'
    ],
    sha256: BOOTSTRAP_SHA256
  },
  // CAM++ 说话人嵌入单文件（~27MB；官方 release tag 拼写为 speaker-recongition-models）
  'speaker-embed': {
    urls: [
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx'
    ],
    sha256: BOOTSTRAP_SHA256
  }
}

/**
 * dev 模型目录 resources/models/（gitignore，由 scripts/fetch-models.mjs 填充）；
 * 生产环境用 userData 目录。实际 sha256 以 .hashes.json 学习值为准（Ruling Q9）。
 */
export const MODEL_CATALOG: readonly ModelEntry[] = MODEL_CATALOG_META.map((meta) => ({
  ...meta,
  ...CATALOG_SOURCES[meta.id]
}))

export interface DownloadProgress {
  received: number
  /** 服务器 Content-Length 未知时为 null（回退 catalog bytes 估算） */
  total: number | null
}

export interface ModelManager {
  list(): Promise<ModelStatus[]>
  download(id: ModelId, onProgress?: (p: DownloadProgress) => void): Promise<void>
  importLocal(id: ModelId, filePath: string): Promise<void>
  remove(id: ModelId): Promise<void>
}

export interface ModelManagerOptions {
  /** 测试注入；默认 MODEL_CATALOG */
  catalog?: readonly ModelEntry[]
}

export const HASH_CACHE_FILE = '.hashes.json'

type HashCache = Record<string, string>

const MAX_REDIRECTS = 5
const REQUEST_TIMEOUT_MS = 120_000
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308])

/** 流式 sha256（大文件不整读内存） */
function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk: Buffer) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })
}

async function loadHashCache(dir: string): Promise<HashCache> {
  try {
    const parsed = JSON.parse(await readFile(join(dir, HASH_CACHE_FILE), 'utf8')) as unknown
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as HashCache
    }
  } catch {
    // 缺失或损坏 → 空缓存（只在哨兵模式下学习时重建）
  }
  return {}
}

async function saveHashCache(dir: string, cache: HashCache): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, HASH_CACHE_FILE), `${JSON.stringify(cache, null, 2)}\n`, 'utf8')
}

/** 期望 hash：catalog 显式值优先，哨兵则用已学习值；null = 尚未学习 */
export function resolveExpectedSha(entry: ModelEntry, cache: HashCache): string | null {
  if (entry.sha256 !== BOOTSTRAP_SHA256) return entry.sha256
  return cache[entry.id] ?? null
}

/** 单跳请求；手动跟随最多 5 跳重定向 */
function openUrl(url: string, rangeStart: number, hops: number): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    if (hops > MAX_REDIRECTS) {
      reject(new Error(`too many redirects for ${url}`))
      return
    }
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      reject(new Error(`invalid url: ${url}`))
      return
    }
    const getter = parsed.protocol === 'https:' ? httpsGet : httpGet
    const headers: Record<string, string> = {
      'user-agent': 'aurora-model-manager',
      accept: '*/*'
    }
    if (rangeStart > 0) headers.range = `bytes=${rangeStart}-`
    const req = getter(parsed, { headers }, (res) => {
      const code = res.statusCode ?? 0
      if (REDIRECT_CODES.has(code)) {
        const location = res.headers.location
        res.resume()
        if (!location) {
          reject(new Error(`redirect without location: ${url}`))
          return
        }
        resolve(openUrl(new URL(location, parsed).toString(), rangeStart, hops + 1))
        return
      }
      resolve(res)
    })
    req.on('error', reject)
    req.setTimeout(REQUEST_TIMEOUT_MS, () => {
      req.destroy(new Error(`timeout downloading ${url}`))
    })
  })
}

/**
 * 本地 .part 与服务端状态不一致（HTTP 416，或 206 的 Content-Range 起点 ≠ .part 大小）：
 * 残包已失效，继续追加会拼出损坏文件，需删除后同源整包重下。
 */
class StaleResumeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StaleResumeError'
  }
}

/** 解析 `bytes 123-456/789` 的起点；缺失或无法解析返回 null */
function contentRangeStart(header: string | undefined): number | null {
  const match = header === undefined ? null : /^bytes\s+(\d+)-/i.exec(header)
  return match ? Number(match[1]) : null
}

/** 下载单个 URL 到 .part（Range 续传；200 覆盖模式） */
async function downloadTo(
  url: string,
  partPath: string,
  fallbackTotal: number,
  onProgress?: (p: DownloadProgress) => void
): Promise<void> {
  let start = 0
  try {
    start = (await stat(partPath)).size
  } catch {
    start = 0
  }
  const res = await openUrl(url, start, 0)
  const code = res.statusCode ?? 0
  if (code === 416) {
    // Range 越界（如残包已满长）→ 交给上层删 .part 后整包重下
    res.resume()
    throw new StaleResumeError(`HTTP 416 resuming at byte ${start}: ${url}`)
  }
  if (code === 206) {
    // 续传：Content-Range 起点必须与本地 .part 大小一致
    const serverStart = contentRangeStart(res.headers['content-range'])
    if (start > 0 && serverStart !== start) {
      res.resume()
      throw new StaleResumeError(
        `content-range start ${String(serverStart)} != .part size ${start}: ${url}`
      )
    }
  } else if (code === 200) {
    start = 0 // 服务器忽略 Range（或本来无 .part）→ 全量覆盖
  } else {
    res.resume()
    throw new Error(`download failed: HTTP ${code} ${url}`)
  }
  const contentLength = Number.parseInt(res.headers['content-length'] ?? '', 10)
  const total =
    Number.isFinite(contentLength) && contentLength >= 0 ? start + contentLength : fallbackTotal

  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(partPath, { flags: start > 0 ? 'a' : 'w' })
    let received = start
    let settled = false
    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      out.destroy()
      res.destroy()
      reject(err)
    }
    res.on('data', (chunk: Buffer) => {
      if (settled) return
      received += chunk.length
      if (!out.write(chunk)) res.pause()
      onProgress?.({ received, total })
    })
    out.on('drain', () => res.resume())
    res.on('end', () => out.end())
    res.on('error', fail)
    out.on('error', fail)
    out.on('close', () => {
      if (settled) return
      settled = true
      resolve()
    })
  })
}

/**
 * 单源下载（残包自愈）：416 / Content-Range 起点不符时删除 .part，
 * 同一源无 Range 头整包重下一次；重试仍失败才交给下一源兜底。
 */
async function downloadFromSource(
  url: string,
  partPath: string,
  fallbackTotal: number,
  onProgress?: (p: DownloadProgress) => void
): Promise<void> {
  try {
    await downloadTo(url, partPath, fallbackTotal, onProgress)
  } catch (err) {
    if (!(err instanceof StaleResumeError)) throw err
    await rm(partPath, { force: true })
    await downloadTo(url, partPath, fallbackTotal, onProgress)
  }
}

/**
 * 校验 .part 内容 hash：已知/已学习 hash 必须一致（不一致删除 .part）；
 * 哨兵尚未学习时只返回 actual，由调用方在**内容可用后**再学习（不在这里落盘）。
 */
async function checkPartHash(
  entry: ModelEntry,
  partPath: string,
  cache: HashCache
): Promise<{ actual: string; expected: string | null }> {
  const actual = await hashFile(partPath)
  const expected = resolveExpectedSha(entry, cache)
  if (expected !== null && actual !== expected) {
    await rm(partPath, { force: true })
    throw new Error(`sha256 mismatch for ${entry.id}: expected ${expected}, got ${actual}`)
  }
  return { actual, expected }
}

/**
 * 单文件完成落盘：流式校验（已知 hash/已学习 hash）或学习哨兵 hash，
 * 通过后原子 rename .part → 最终文件。单文件无后续解包校验，学习即完成。
 */
async function finalizePart(
  dir: string,
  entry: ModelEntry,
  partPath: string,
  finalPath: string,
  cache: HashCache
): Promise<void> {
  const { actual, expected } = await checkPartHash(entry, partPath, cache)
  if (expected === null) {
    cache[entry.id] = actual
    await saveHashCache(dir, cache)
  }
  await rename(partPath, finalPath)
}

export function createModelManager(
  modelsDir: string,
  options: ModelManagerOptions = {}
): ModelManager {
  const catalog = options.catalog ?? MODEL_CATALOG

  function entryOf(id: ModelId): ModelEntry {
    const entry = catalog.find((m) => m.id === id)
    if (!entry) throw new Error(`unknown model: ${id}`)
    return entry
  }

  /** 单文件落盘路径：带 dirName 时 `<modelsDir>/<dirName>/<fileName>`（Plan 6 T4） */
  function resolveFinalPath(entry: ModelEntry): string {
    return entry.dirName !== undefined
      ? join(modelsDir, entry.dirName, entry.fileName)
      : join(modelsDir, entry.fileName)
  }

  /**
   * 目录型资产激活判定（与 provider 口径一致）：
   * - asr/tts：目录含 tokens.txt 且至少一个 *.onnx；
   * - diarize（Plan 6 T4）：目录含至少一个 *.onnx 即激活（pyannote 分段/嵌入模型无 tokens.txt）。
   * 返回目录内文件总大小（顶层文件，归档内 test_wavs 等子目录不计）。
   */
  async function dirModelState(
    dir: string,
    kind: ModelKind
  ): Promise<{ present: boolean; sizeBytes: number }> {
    let entries: string[]
    try {
      entries = await readdir(dir)
    } catch {
      return { present: false, sizeBytes: 0 }
    }
    let hasOnnx = false
    let sizeBytes = 0
    for (const name of entries) {
      const lower = name.toLowerCase()
      if (lower.endsWith('.onnx')) hasOnnx = true
      try {
        const st = await stat(join(dir, name))
        if (st.isFile()) sizeBytes += st.size
      } catch {
        // 竞态删除忽略
      }
    }
    const hasTokens = kind === 'diarize' || entries.includes('tokens.txt')
    return { present: hasOnnx && hasTokens, sizeBytes }
  }

  /**
   * tar.bz2 解包（GNU tar / bsdtar 均支持 -xjf --strip-components）。
   * Windows 下以归档所在目录为 cwd + 相对路径调用：GNU tar 会把
   * `C:\...` 形式的绝对路径误判为远程主机（Cannot connect to C:）。
   */
  async function extractArchive(archivePath: string, stagingDir: string): Promise<void> {
    await mkdir(stagingDir, { recursive: true })
    const cwd = dirname(archivePath)
    try {
      await promisify(execFile)(
        'tar',
        ['-xjf', basename(archivePath), '-C', relative(cwd, stagingDir), '--strip-components=1'],
        { cwd }
      )
    } catch (err) {
      const detail =
        err !== null && typeof err === 'object' && 'stderr' in err
          ? String((err as { stderr?: unknown }).stderr ?? '').trim().slice(-2000)
          : err instanceof Error
            ? err.message
            : String(err)
      throw new Error(`tar extraction failed: ${detail}`)
    }
  }

  async function list(): Promise<ModelStatus[]> {
    const out: ModelStatus[] = []
    for (const entry of catalog) {
      if (entry.dirName !== undefined && entry.archive === true) {
        const dir = join(modelsDir, entry.dirName)
        const state = await dirModelState(dir, entry.kind)
        let mtimeMs: number | null = null
        try {
          mtimeMs = (await stat(dir)).mtimeMs
        } catch {
          // 不存在
        }
        out.push({
          id: entry.id,
          kind: entry.kind,
          fileName: entry.fileName,
          path: dir,
          present: state.present,
          sizeBytes: state.present ? state.sizeBytes : null,
          mtimeMs
        })
        continue
      }
      // 单文件（可带 dirName：<modelsDir>/<dirName>/<fileName>，Plan 6 T4）
      const path = resolveFinalPath(entry)
      let sizeBytes: number | null = null
      let mtimeMs: number | null = null
      try {
        const st = await stat(path)
        sizeBytes = st.size
        mtimeMs = st.mtimeMs
      } catch {
        // 不存在
      }
      out.push({
        id: entry.id,
        kind: entry.kind,
        fileName: entry.fileName,
        path,
        present: sizeBytes !== null,
        sizeBytes,
        mtimeMs
      })
    }
    return out
  }

  /**
   * 归档安装（下载/导入共用）：解包 staging → 校验激活 → 原子替换目录 →
   * （哨兵）学习归档 hash → 删除归档。
   *
   * Ruling（Fix round 1）：**先解包校验、后学习 hash**。坏内容不得写入
   * `.hashes.json`（否则后续正确归档会被 sha 拒绝，永久污染）；解包/校验失败
   * 保留归档文件供重试，仅完整成功后删除。
   */
  async function installArchive(
    entry: ModelEntry,
    archivePath: string,
    cache: HashCache,
    /** 哨兵模式本次实际归档 hash；已知/已学习 hash 时为 null（无需学习） */
    learnSha: string | null
  ): Promise<void> {
    const dirName = entry.dirName as string
    const targetDir = join(modelsDir, dirName)
    const stagingDir = join(modelsDir, `.staging-${entry.id}`)
    await rm(stagingDir, { recursive: true, force: true })
    let learned = false
    try {
      await extractArchive(archivePath, stagingDir)
      if (!(await dirModelState(stagingDir, entry.kind)).present) {
        throw new Error(
          `extracted archive for ${entry.id} is missing required model files (${entry.kind === 'diarize' ? '*.onnx' : '*.onnx + tokens.txt'})`
        )
      }
      await rm(targetDir, { recursive: true, force: true })
      await rename(stagingDir, targetDir)
      if (learnSha !== null) {
        cache[entry.id] = learnSha
        await saveHashCache(modelsDir, cache)
        learned = true
      }
    } catch (err) {
      // 失败：不学习；若本次已写入学习值则回滚（防御性，正常路径不会先写）
      if (learned) {
        delete cache[entry.id]
        await saveHashCache(modelsDir, cache).catch(() => undefined)
      }
      await rm(stagingDir, { recursive: true, force: true })
      throw err
    }
    await rm(stagingDir, { recursive: true, force: true })
    // 仅完整成功后删除归档（失败保留供重试）
    await rm(archivePath, { force: true })
  }

  /**
   * 归档下载落盘 + 解包：下载 .part → hash 校验（哨兵仅计算不学习）→ 重命名为
   * `<modelsDir>/<id>.tar.bz2` → installArchive（解包校验后原子替换并学习/删除归档）。
   */
  async function downloadArchive(
    entry: ModelEntry,
    cache: HashCache,
    onProgress?: (p: DownloadProgress) => void
  ): Promise<void> {
    const targetDir = join(modelsDir, entry.dirName as string)
    if ((await dirModelState(targetDir, entry.kind)).present) return
    const archivePath = join(modelsDir, `${entry.id}.tar.bz2`)
    const partPath = `${archivePath}.part`
    let lastError: Error | null = null
    let learnSha: string | null = null
    for (const url of entry.urls) {
      try {
        await downloadFromSource(url, partPath, entry.bytes, onProgress)
        const { actual, expected } = await checkPartHash(entry, partPath, cache)
        learnSha = expected === null ? actual : null
        await rename(partPath, archivePath)
        lastError = null
        break
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
      }
    }
    if (lastError !== null) {
      throw new Error(`all sources failed for ${entry.id}: ${lastError.message}`)
    }
    await installArchive(entry, archivePath, cache, learnSha)
  }

  async function download(
    id: ModelId,
    onProgress?: (p: DownloadProgress) => void
  ): Promise<void> {
    const entry = entryOf(id)
    await mkdir(modelsDir, { recursive: true })
    const cache = await loadHashCache(modelsDir)
    if (entry.dirName !== undefined && entry.archive === true) {
      await downloadArchive(entry, cache, onProgress)
      return
    }
    const finalPath = resolveFinalPath(entry)
    const partPath = `${finalPath}.part`
    if (entry.dirName !== undefined) await mkdir(join(modelsDir, entry.dirName), { recursive: true })

    if (existsSync(finalPath)) {
      const actual = await hashFile(finalPath)
      const expected = resolveExpectedSha(entry, cache)
      if (expected === null) {
        // 本地已有但 catalog 为哨兵：视为学习完成后直接采用
        cache[entry.id] = actual
        await saveHashCache(modelsDir, cache)
        return
      }
      if (actual === expected) return
      // 内容损坏/被替换 → 重新下载
      await rm(finalPath, { force: true })
    }

    let lastError: Error | null = null
    for (const url of entry.urls) {
      try {
        await downloadFromSource(url, partPath, entry.bytes, onProgress)
        await finalizePart(modelsDir, entry, partPath, finalPath, cache)
        return
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
      }
    }
    throw new Error(`all sources failed for ${entry.id}: ${lastError?.message ?? 'unknown'}`)
  }

  async function importLocal(id: ModelId, filePath: string): Promise<void> {
    const entry = entryOf(id)
    await mkdir(modelsDir, { recursive: true })
    const cache = await loadHashCache(modelsDir)
    if (entry.dirName !== undefined && entry.archive === true) {
      // 归档模型：导入的必须是 tar.bz2 归档；先校验 hash（哨兵仅计算），解包校验成功后才学习
      const archivePath = join(modelsDir, `${entry.id}.tar.bz2`)
      const archivePart = `${archivePath}.part`
      await copyFile(filePath, archivePart)
      let learnSha: string | null
      try {
        const { actual, expected } = await checkPartHash(entry, archivePart, cache)
        learnSha = expected === null ? actual : null
        await rename(archivePart, archivePath)
      } catch (err) {
        await rm(archivePart, { force: true })
        throw err
      }
      await installArchive(entry, archivePath, cache, learnSha)
      return
    }
    const finalPath = resolveFinalPath(entry)
    const partPath = `${finalPath}.part`
    if (entry.dirName !== undefined) await mkdir(join(modelsDir, entry.dirName), { recursive: true })
    await copyFile(filePath, partPath)
    try {
      await finalizePart(modelsDir, entry, partPath, finalPath, cache)
    } catch (err) {
      await rm(partPath, { force: true })
      throw err
    }
  }

  async function remove(id: ModelId): Promise<void> {
    const entry = entryOf(id)
    if (entry.dirName !== undefined && entry.archive === true) {
      await rm(join(modelsDir, entry.dirName), { recursive: true, force: true })
      await rm(join(modelsDir, `${entry.id}.tar.bz2`), { force: true })
      await rm(join(modelsDir, `${entry.id}.tar.bz2.part`), { force: true })
      return
    }
    const finalPath = resolveFinalPath(entry)
    await rm(finalPath, { force: true })
    await rm(`${finalPath}.part`, { force: true })
  }

  return { list, download, importLocal, remove }
}
