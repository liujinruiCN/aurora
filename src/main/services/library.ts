import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { textFingerprint } from '@shared/normalize'
import type { TranscriptDoc } from '@shared/transcript'
import { toJson } from '@shared/transcript/writer'
import { parseJson } from '@shared/transcript/parse-json'

/**
 * 材料库服务（Plan 3 T4）：`<baseDir>/records/index.json` 保存材料与记录索引，
 * 转写正文落在 `<baseDir>/records/transcripts/<recordId>.json`。
 *
 * 去重语义：材料以文本指纹（`textFingerprint(段落文本拼接, sha256)`）为 id；
 * 同指纹再次注册沿用材料并更新 activeRecordId（isNewMaterial=false），记录每次新增。
 * mediaHash 由调用方（RecognitionService）计算后传入，本服务不读取媒体文件。
 */

/** 材料分类（记录页手动标注） */
export type MaterialCategory = 'lesson' | 'pre' | 'other'

/** 识别来源类型；Plan 4 可扩展（如 pdf） */
export type SourceType = 'audio' | 'video' | 'image' | 'text' | 'tts'

/** 记录状态；当前仅 ready，Plan 4 清理策略可能扩展 */
export type RecordStatus = 'ready'

export interface RecordEntry {
  id: string
  materialId: string
  createdAt: string
  sourcePath: string
  sourceType: SourceType
  mediaHash: string
  fingerprint: string
  engine: string
  language: string
  durationMs: number
  wordCount: number
  transcriptId: string
  status: RecordStatus
  title: string
}

export interface MaterialEntry {
  /** 材料 id = 文本指纹 */
  id: string
  category: MaterialCategory
  title: string
  activeRecordId: string
}

export interface RegisterResultInput {
  sourcePath: string
  sourceType: SourceType
  /** 媒体文件哈希（由调用方计算；纯文本/TTS 可为空串） */
  mediaHash: string
  doc: TranscriptDoc
  engine: string
  language: string
  durationMs: number
  /** 标题提示；缺省回退源文件名（去扩展名） */
  titleHint?: string
}

export interface RegisterResult {
  record: RecordEntry
  material: MaterialEntry
  isNewMaterial: boolean
}

export interface LibraryDeps {
  /** 指纹摘要函数，接收已归一化文本；默认 node:crypto sha256 十六进制 */
  sha256?: (text: string) => Promise<string>
  /** 记录 ID 生成器；默认时间戳 base36 + 随机后缀 */
  idGen?: () => string
}

export interface LibraryService {
  registerResult(input: RegisterResultInput): Promise<RegisterResult>
  listMaterials(): Promise<MaterialEntry[]>
  listRecords(): Promise<RecordEntry[]>
  /** 按记录 id 读取转写正文；记录或文件缺失/损坏返回 null */
  getTranscript(recordId: string): Promise<TranscriptDoc | null>
  setCategory(materialId: string, category: MaterialCategory): Promise<MaterialEntry>
  relinkActive(materialId: string, recordId: string): Promise<MaterialEntry>
  /** 仅从索引移除记录，不删除 transcripts 文件（Plan 4 清理策略） */
  removeRecord(id: string): Promise<void>
  /** 覆盖写转写正文并同步词数（结果面板段落编辑，Plan 3 T8） */
  updateTranscript(recordId: string, doc: TranscriptDoc): Promise<RecordEntry>
}

/** 索引文件形状（version 固定 1） */
interface LibraryIndex {
  version: 1
  materials: MaterialEntry[]
  records: RecordEntry[]
}

const CATEGORIES: readonly MaterialCategory[] = ['lesson', 'pre', 'other']

/** 默认 sha256：node:crypto 十六进制摘要 */
async function nodeSha256(text: string): Promise<string> {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 默认记录 id：时间戳 base36 + 6 位随机后缀（单机碰撞概率可忽略） */
function defaultIdGen(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** 词数：优先计词级数组；无词段落（text/ocr 后端）回退按空白分词 */
function countWords(doc: TranscriptDoc): number {
  let total = 0
  for (const segment of doc.segments) {
    total +=
      segment.words.length > 0
        ? segment.words.length
        : segment.text.split(/\s+/).filter((token) => token.length > 0).length
  }
  return total
}

/** 源文件名去扩展名（标题回退） */
function stripExtension(path: string): string {
  const name = basename(path)
  const ext = extname(name)
  return ext.length > 0 ? name.slice(0, -ext.length) : name
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRecordEntry(value: unknown): value is RecordEntry {
  if (!isRecord(value)) return false
  return (
    typeof value['id'] === 'string' &&
    typeof value['materialId'] === 'string' &&
    typeof value['createdAt'] === 'string' &&
    typeof value['sourcePath'] === 'string' &&
    typeof value['sourceType'] === 'string' &&
    typeof value['mediaHash'] === 'string' &&
    typeof value['fingerprint'] === 'string' &&
    typeof value['engine'] === 'string' &&
    typeof value['language'] === 'string' &&
    typeof value['durationMs'] === 'number' &&
    Number.isFinite(value['durationMs']) &&
    typeof value['wordCount'] === 'number' &&
    Number.isFinite(value['wordCount']) &&
    typeof value['transcriptId'] === 'string' &&
    typeof value['status'] === 'string' &&
    typeof value['title'] === 'string'
  )
}

function isMaterialEntry(value: unknown): value is MaterialEntry {
  if (!isRecord(value)) return false
  return (
    typeof value['id'] === 'string' &&
    typeof value['category'] === 'string' &&
    CATEGORIES.includes(value['category'] as MaterialCategory) &&
    typeof value['title'] === 'string' &&
    typeof value['activeRecordId'] === 'string'
  )
}

function emptyIndex(): LibraryIndex {
  return { version: 1, materials: [], records: [] }
}

export function createLibraryService(baseDir: string, deps: LibraryDeps = {}): LibraryService {
  const recordsDir = join(baseDir, 'records')
  const transcriptsDir = join(recordsDir, 'transcripts')
  const indexFile = join(recordsDir, 'index.json')
  const sha256 = deps.sha256 ?? nodeSha256
  const idGen = deps.idGen ?? defaultIdGen
  let cache: LibraryIndex | null = null
  let loadPromise: Promise<LibraryIndex> | null = null

  /**
   * 解析索引内容（单次磁盘读取）：
   * - 文件缺失（ENOENT）→ 空索引；其余 fs 错误（EACCES/EBUSY/EIO/EMFILE…）上抛，
   *   不静默清空缓存，让后续操作暴露真实 I/O 故障；
   * - 内容损坏（JSON 解析失败或形状校验不符）→ 空索引，且**不**立即改写文件——
   *   损坏内容保留在磁盘上，直到下一次写入才被覆盖。
   */
  async function readIndex(): Promise<LibraryIndex> {
    let raw: string
    try {
      raw = await readFile(indexFile, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return emptyIndex()
      throw err
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return emptyIndex()
    }
    if (!isRecord(parsed) || !Array.isArray(parsed['records']) || !Array.isArray(parsed['materials'])) {
      return emptyIndex()
    }
    return {
      version: 1,
      materials: parsed['materials'].filter(isMaterialEntry),
      records: parsed['records'].filter(isRecordEntry)
    }
  }

  /**
   * 索引读取入口：冷启动并发调用共享同一个在途加载 Promise（只读一次盘），
   * 加载失败时清除在途引用并上抛，后续调用可重试（已成功的缓存不被失败覆盖）。
   */
  function load(): Promise<LibraryIndex> {
    if (cache) return Promise.resolve(cache)
    if (!loadPromise) {
      loadPromise = readIndex().then(
        (index) => {
          cache = index
          loadPromise = null
          return index
        },
        (err: unknown) => {
          loadPromise = null
          throw err
        }
      )
    }
    return loadPromise
  }

  /** 原子写索引：tmp + rename，成功后更新缓存 */
  async function persist(next: LibraryIndex): Promise<void> {
    await mkdir(recordsDir, { recursive: true })
    const tmp = `${indexFile}.tmp`
    await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
    await rename(tmp, indexFile)
    cache = next
  }

  /** 转写正文原子写（复用 shared toJson，保持 version 1 形状） */
  async function writeTranscript(recordId: string, doc: TranscriptDoc): Promise<void> {
    await mkdir(transcriptsDir, { recursive: true })
    const file = join(transcriptsDir, `${recordId}.json`)
    const tmp = `${file}.tmp`
    await writeFile(tmp, toJson(doc), 'utf8')
    await rename(tmp, file)
  }

  /**
   * 串行化所有索引读改写：识别队列本身单并发，此链可防 IPC 并发注册互相覆盖。
   * 前序任务失败不阻断后续任务。
   */
  let tail: Promise<unknown> = Promise.resolve()
  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  function registerResult(input: RegisterResultInput): Promise<RegisterResult> {
    return exclusive(async () => {
      const joined = input.doc.segments.map((segment) => segment.text).join('\n')
      const fingerprint = await textFingerprint(joined, sha256)
      const id = idGen()
      const title = input.titleHint?.trim() || stripExtension(input.sourcePath)
      const record: RecordEntry = {
        id,
        materialId: fingerprint,
        createdAt: new Date().toISOString(),
        sourcePath: input.sourcePath,
        sourceType: input.sourceType,
        mediaHash: input.mediaHash,
        fingerprint,
        engine: input.engine,
        language: input.language,
        durationMs: input.durationMs,
        wordCount: countWords(input.doc),
        transcriptId: id,
        status: 'ready',
        title
      }
      await writeTranscript(id, input.doc)
      const index = await load()
      const existing = index.materials.find((material) => material.id === fingerprint)
      const material: MaterialEntry = existing
        ? { ...existing, activeRecordId: id }
        : { id: fingerprint, category: 'other', title, activeRecordId: id }
      const next: LibraryIndex = {
        version: 1,
        materials: existing
          ? index.materials.map((item) => (item.id === fingerprint ? material : item))
          : [...index.materials, material],
        records: [...index.records, record]
      }
      await persist(next)
      return { record: { ...record }, material: { ...material }, isNewMaterial: !existing }
    })
  }

  async function listMaterials(): Promise<MaterialEntry[]> {
    return (await load()).materials.map((material) => ({ ...material }))
  }

  async function listRecords(): Promise<RecordEntry[]> {
    return (await load()).records.map((record) => ({ ...record }))
  }

  async function getTranscript(recordId: string): Promise<TranscriptDoc | null> {
    const record = (await load()).records.find((item) => item.id === recordId)
    if (!record) return null
    try {
      return parseJson(await readFile(join(transcriptsDir, `${record.transcriptId}.json`), 'utf8'))
    } catch {
      return null
    }
  }

  function setCategory(materialId: string, category: MaterialCategory): Promise<MaterialEntry> {
    return exclusive(async () => {
      // 运行时枚举校验：IPC 边界可能传入类型系统之外的任意值
      if (!CATEGORIES.includes(category)) throw new Error('invalid category')
      const index = await load()
      const material = index.materials.find((item) => item.id === materialId)
      if (!material) throw new Error(`unknown material: ${materialId}`)
      const updated: MaterialEntry = { ...material, category }
      await persist({
        ...index,
        materials: index.materials.map((item) => (item.id === materialId ? updated : item))
      })
      return { ...updated }
    })
  }

  function relinkActive(materialId: string, recordId: string): Promise<MaterialEntry> {
    return exclusive(async () => {
      const index = await load()
      const material = index.materials.find((item) => item.id === materialId)
      if (!material) throw new Error(`unknown material: ${materialId}`)
      const record = index.records.find((item) => item.id === recordId)
      if (!record) throw new Error(`unknown record: ${recordId}`)
      if (record.materialId !== materialId) {
        throw new Error(`record ${recordId} does not belong to material ${materialId}`)
      }
      const updated: MaterialEntry = { ...material, activeRecordId: recordId }
      await persist({
        ...index,
        materials: index.materials.map((item) => (item.id === materialId ? updated : item))
      })
      return { ...updated }
    })
  }

  function removeRecord(id: string): Promise<void> {
    return exclusive(async () => {
      const index = await load()
      const removed = index.records.find((record) => record.id === id)
      // 幂等：未知 id 静默返回
      if (!removed) return
      const records = index.records.filter((record) => record.id !== id)
      // 被删记录若是材料活动记录，重指向同材料剩余最新记录（追加序即时间序）；
      // 若该材料已无记录，材料保留且 activeRecordId 悬空（由 Plan 4 清理策略处理）。
      const replacement = records.filter((record) => record.materialId === removed.materialId).at(-1)
      const materials = index.materials.map((material) =>
        material.activeRecordId === id && replacement
          ? { ...material, activeRecordId: replacement.id }
          : material
      )
      await persist({ version: 1, materials, records })
    })
  }

  function updateTranscript(recordId: string, doc: TranscriptDoc): Promise<RecordEntry> {
    return exclusive(async () => {
      const index = await load()
      const record = index.records.find((item) => item.id === recordId)
      if (!record) throw new Error(`unknown record: ${recordId}`)
      await writeTranscript(record.transcriptId, doc)
      const updated: RecordEntry = { ...record, wordCount: countWords(doc) }
      await persist({
        ...index,
        records: index.records.map((item) => (item.id === recordId ? updated : item))
      })
      return { ...updated }
    })
  }

  return {
    registerResult,
    listMaterials,
    listRecords,
    getTranscript,
    setCategory,
    relinkActive,
    removeRecord,
    updateTranscript
  }
}
