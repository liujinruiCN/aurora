import type { MaterialEntry, RecordEntry } from './library'
import type { TranscriptDoc } from './transcript'

/** 识别后端：auto 由服务层按输入类型选择具体后端 */
export type RecognitionBackend = 'auto' | 'text' | 'stt' | 'ocr'

/** 可用识别引擎（更多引擎在 Plan 4 追加） */
export type EngineId = 'whisper-base' | 'whisper-small' | 'text' | 'ocr'

/** 导出格式；UI 层的 'all' 展开为 OUTPUT_FORMATS 全集 */
export type OutputFormat = 'txt' | 'md' | 'srt' | 'vtt' | 'json' | 'csv'

/** 全部导出格式（顺序即 UI 展示顺序） */
export const OUTPUT_FORMATS: readonly OutputFormat[] = ['txt', 'md', 'srt', 'vtt', 'json', 'csv']

/** 一次识别任务的选项 */
export interface RecognitionOptions {
  engine: EngineId
  language: string
  backend: RecognitionBackend
  diarize: boolean
  timestamps: boolean
  markUncertain: boolean
  punctuation: boolean
  normalizeText: boolean
  outputs: OutputFormat[]
}

/** 识别任务请求（IPC recognition:start 入参） */
export interface RecognitionStartInput {
  path: string
  options: RecognitionOptions
}

/** 识别任务阶段：预处理 → 识别 → 后处理 → 入库/写出 → 完成 / 失败 */
export type JobPhase = 'preprocess' | 'recognize' | 'post' | 'write' | 'done' | 'error'

/**
 * 识别任务事件（单并发队列；progress 恒在 0..1）。
 * done 携带入库结果与输出文件路径；error 携带用户可读原因（取消时为 'canceled'）。
 */
export interface JobEvent {
  jobId: string
  phase: JobPhase
  progress: number
  record?: RecordEntry
  material?: MaterialEntry
  isNewMaterial?: boolean
  outputs?: string[]
  /** done 携带的后处理正文（结果面板渲染/段落编辑/送入提词器，T8） */
  doc?: TranscriptDoc
  error?: string
}

/** 引擎可用性（recognition:engines）：available=false 时给出原因（如 OCR 语言包缺失） */
export interface EngineStatus {
  id: EngineId
  label: string
  available: boolean
  reason?: string
}
