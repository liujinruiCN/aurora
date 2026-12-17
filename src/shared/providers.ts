import type { EngineId, RecognitionOptions } from './recognition'
import type { TranscriptDoc, TranscriptWord } from './transcript'

/** 识别输入：媒体文件 / 文本文件 / 图片 */
export type ProviderInput = { kind: 'media' | 'text' | 'image'; path: string }

/** provider 运行上下文：进度回调（0..1）与取消信号 */
export interface RecognizeContext {
  onProgress(progress: number): void
  signal: AbortSignal
}

/** supports() 结果：不支持时给出用户可读原因 */
export type SupportCheck = { ok: true } | { ok: false; reason: string }

/** 识别 provider（whisper / text / ocr …） */
export interface RecognitionProvider {
  id: EngineId
  label: string
  supports(opts: RecognitionOptions): SupportCheck
  recognize(input: ProviderInput, ctx: RecognizeContext): Promise<TranscriptDoc>
}

/** 合成结果：wav 路径、时长与词级时间轴（供提词器复用） */
export interface TtsResult {
  wavPath: string
  durationMs: number
  words: TranscriptWord[]
}

/** 语音合成 provider */
export interface TtsProvider {
  id: 'sherpa' | 'sapi'
  synthesize(text: string, opts: { language: string; voice?: string }): Promise<TtsResult>
}
