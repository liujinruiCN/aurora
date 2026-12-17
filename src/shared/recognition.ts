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
