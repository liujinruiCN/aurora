import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { get as httpGet, type IncomingMessage } from 'node:http'
import { get as httpsGet } from 'node:https'
import { join } from 'node:path'

export type ModelId = 'whisper-base' | 'vits-zh' | 'vits-en'
export type ModelKind = 'whisper' | 'tts'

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
}

/**
 * dev 模型目录 resources/models/（gitignore，由 scripts/fetch-models.mjs 填充）；
 * 生产环境用 userData 目录。实际 sha256 以 .hashes.json 学习值为准（Ruling Q9）。
 */
export const MODEL_CATALOG: readonly ModelEntry[] = [
  {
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
  {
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
  {
    id: 'vits-en',
    kind: 'tts',
    fileName: 'en_US-lessac-medium.onnx',
    urls: [
      'https://hf-mirror.com/csukuangfj/vits-piper-en_US-lessac-medium/resolve/main/en_US-lessac-medium.onnx',
      'https://huggingface.co/csukuangfj/vits-piper-en_US-lessac-medium/resolve/main/en_US-lessac-medium.onnx'
    ],
    sha256: BOOTSTRAP_SHA256,
    bytes: 63201425
  }
]

export interface ModelStatus {
  id: ModelId
  kind: ModelKind
  fileName: string
  path: string
  present: boolean
  sizeBytes: number | null
  mtimeMs: number | null
}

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
 * 完成落盘：流式校验（已知 hash/已学习 hash）或学习哨兵 hash，
 * 通过后原子 rename .part → 最终文件。
 */
async function finalizePart(
  dir: string,
  entry: ModelEntry,
  partPath: string,
  finalPath: string,
  cache: HashCache
): Promise<void> {
  const actual = await hashFile(partPath)
  const expected = resolveExpectedSha(entry, cache)
  if (expected !== null) {
    if (actual !== expected) {
      await rm(partPath, { force: true })
      throw new Error(`sha256 mismatch for ${entry.id}: expected ${expected}, got ${actual}`)
    }
  } else {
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

  async function list(): Promise<ModelStatus[]> {
    const out: ModelStatus[] = []
    for (const entry of catalog) {
      const path = join(modelsDir, entry.fileName)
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

  async function download(
    id: ModelId,
    onProgress?: (p: DownloadProgress) => void
  ): Promise<void> {
    const entry = entryOf(id)
    await mkdir(modelsDir, { recursive: true })
    const cache = await loadHashCache(modelsDir)
    const finalPath = join(modelsDir, entry.fileName)
    const partPath = `${finalPath}.part`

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
    const finalPath = join(modelsDir, entry.fileName)
    const partPath = `${finalPath}.part`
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
    await rm(join(modelsDir, entry.fileName), { force: true })
    await rm(join(modelsDir, `${entry.fileName}.part`), { force: true })
  }

  return { list, download, importLocal, remove }
}
