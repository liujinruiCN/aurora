import type { EngineId, RecognitionOptions } from './recognition'
import type { TranscriptDoc } from './transcript'

/** 识别输入：媒体文件 / 文本文件 / 图片 */
export type ProviderInput = { kind: 'media' | 'text' | 'image'; path: string }

/** provider 运行上下文：进度回调（0..1）与取消信号 */
export interface RecognizeContext {
  onProgress(progress: number): void
  signal: AbortSignal
}

/** supports() 结果：不支持时给出用户可读原因 */
export type SupportCheck = { ok: true } | { ok: false; reason: string }

/** recognize() 可选参数：识别语言与词级时间轴开关（provider 按需消费） */
export interface ProviderRecognizeOptions {
  language?: string
  timestamps?: boolean
}

/** 识别 provider（whisper / text / ocr / sherpa-asr …） */
export interface RecognitionProvider {
  id: EngineId
  label: string
  /** 引擎不产生词级时间戳（整段输出，由 interpolate 近似内插；R2） */
  approxTimeline?: boolean
  supports(opts: RecognitionOptions): SupportCheck
  recognize(
    input: ProviderInput,
    ctx: RecognizeContext,
    opts?: ProviderRecognizeOptions
  ): Promise<TranscriptDoc>
}

/** 合成请求选项（服务层指定目标 wav 路径，保证 cache 命名稳定） */
export interface TtsSynthesizeOptions {
  language: string
  /** 目标 wav 绝对路径（provider 直接写该文件） */
  wavPath: string
  /** 保留字段：指定音色/说话人（当前 provider 未消费） */
  voice?: string
}

/** 合成结果：wav 路径与时长（词级时间轴由 TTS 服务按文本占比统一生成） */
export interface TtsResult {
  wavPath: string
  durationMs: number
}

/** 语音合成 provider（sherpa 优先、SAPI 保底，Ruling Q17） */
export interface TtsProvider {
  id: 'sherpa' | 'sapi'
  synthesize(text: string, opts: TtsSynthesizeOptions): Promise<TtsResult>
}
