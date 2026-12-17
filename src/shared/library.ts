import type { TranscriptDoc } from './transcript'

/** 材料分类（记录页手动标注） */
export type MaterialCategory = 'lesson' | 'pre' | 'other'

/** 识别来源类型；Plan 4 可扩展（如 pdf） */
export type SourceType = 'audio' | 'video' | 'image' | 'text' | 'tts'

/** 记录状态；当前仅 ready，Plan 4 清理策略可能扩展 */
export type RecordStatus = 'ready'

/**
 * 识别记录（一次入库的转写结果）。
 * 形状与 LibraryService 的 index.json 一致，由 T4 `services/library` 复用并在 IPC 事件中透出。
 */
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

/** 材料（按文本指纹去重；activeRecordId 指向当前活动记录） */
export interface MaterialEntry {
  /** 材料 id = 文本指纹 */
  id: string
  category: MaterialCategory
  title: string
  activeRecordId: string
}

/** 登记一次识别结果（正文经指纹去重落库） */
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

/** 记录页一次加载的材料+记录快照（`library:list` 单次返回，渲染进程本地分组） */
export interface LibrarySnapshot {
  records: RecordEntry[]
  materials: MaterialEntry[]
}

