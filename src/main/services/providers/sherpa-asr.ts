import { existsSync, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { EngineId, RecognitionOptions } from '@shared/recognition'
import type {
  ProviderInput,
  ProviderRecognizeOptions,
  RecognitionProvider,
  RecognizeContext,
  SupportCheck
} from '@shared/providers'
import type { TranscriptDoc, TranscriptSegment } from '@shared/transcript'

/**
 * sherpa-onnx 质量 ASR provider（Plan 4 T8：SenseVoice / Paraformer）。
 *
 * 契约：recognize 收到的 input 已是 RecognitionService 预处理后的 **16kHz 单声道 wav**
 * （ffmpeg `-ac 1 -ar 16000`）。本 provider 自行解析 RIFF（只接受 PCM 16-bit 单声道，
 * 其余格式以明确错误拒绝），转 Float32Array 后交给 OfflineRecognizer 整段解码。
 *
 * R2 裁定：sherpa 非流式识别不提供词级时间戳 → 单段结果 `{ text, start: 0,
 * end: duration, words: [] }`，由下游 interpolate 近似内插；provider 标记
 * `approxTimeline: true`，UI 显示「近似时间轴（无词级时间戳）」。
 *
 * 线程模型：decode 为同步 CPU 调用（无流式 API），无法中途取消；abort 检查在
 * 解码前后各一次。推理耗时通常 < 音频时长（int8 模型），worker 线程化延后（与 T6
 * TTS worker 相同思路，如需再做）。
 *
 * 原生模块加载：默认 createRequire(import.meta.url) 动态 require sherpa-onnx-node
 * （CJS 构建下 import.meta.url 由 rolldown polyfill 为 __filename，dev/vitest ESM 下
 * 指向本源文件，两种情况都能从项目 node_modules 解析）；测试注入 loadModule。
 */

export type SherpaAsrEngineId = 'sensevoice' | 'paraformer-zh'

/** 本 provider 支持的引擎（顺序即默认优先级） */
export const SHERPA_ASR_ENGINES: readonly SherpaAsrEngineId[] = ['sensevoice', 'paraformer-zh']

/** 模型目录候选名（顺序即优先级；scripts/fetch-models.mjs 解包到第一项） */
export const SHERPA_ASR_MODEL_DIR_NAMES: Record<SherpaAsrEngineId, readonly string[]> = {
  sensevoice: ['sensevoice', 'asr-sensevoice'],
  'paraformer-zh': ['paraformer-zh', 'asr-paraformer-zh']
}

/** SenseVoice 支持的语言集合（其余值收敛到 auto）；paraformer-zh 仅中文，忽略 language */
const SENSEVOICE_LANGUAGES = new Set(['auto', 'zh', 'en', 'ja', 'ko', 'yue'])

const DEFAULT_SAMPLE_RATE = 16000
const DEFAULT_FEATURE_DIM = 80
/** wav 解析错误前缀（supports/recognize 之外的输入格式问题，便于测试与日志定位） */
export const WAV_FORMAT_ERROR = 'sherpa asr wav'

export interface SherpaAsrModel {
  /** 模型目录（绝对路径） */
  dir: string
  /** 主模型 *.onnx（优先 model.int8.onnx，其次 model.onnx，最后首个 *.onnx） */
  model: string
  /** tokens.txt（激活判定必需） */
  tokens: string
}

/** 目录内挑选主模型文件：int8 优先（体积小、CPU 快），其后 fp32，再退首个 *.onnx */
function pickModelFile(dir: string): string | null {
  const preferred = ['model.int8.onnx', 'model.onnx']
  for (const name of preferred) {
    const path = join(dir, name)
    if (existsSync(path)) return path
  }
  try {
    const match = readdirSync(dir).find((file) => file.toLowerCase().endsWith('.onnx'))
    return match === undefined ? null : join(dir, match)
  } catch {
    return null
  }
}

/**
 * 模型激活判定：候选目录内存在 tokens.txt 且存在 *.onnx。
 * 未就绪返回 null（supports → available:false reason 'model missing'）。
 */
export function findAsrModel(modelsDir: string, engineId: SherpaAsrEngineId): SherpaAsrModel | null {
  for (const name of SHERPA_ASR_MODEL_DIR_NAMES[engineId]) {
    const dir = join(modelsDir, name)
    if (!existsSync(join(dir, 'tokens.txt'))) continue
    const model = pickModelFile(dir)
    if (model === null) continue
    return { dir, model, tokens: join(dir, 'tokens.txt') }
  }
  return null
}

/** 解析后的 16-bit PCM 单声道 wav */
export interface ParsedWav {
  sampleRate: number
  samples: Float32Array
  /** 时长（秒）= samples.length / sampleRate */
  durationSeconds: number
}

/**
 * RIFF/WAVE 解析（只支持 PCM 16-bit 单声道）。
 * 逐 chunk 扫描（允许 LIST/fact 等附加块）；fmt/data 缺失或格式不符时抛带
 * `sherpa asr wav` 前缀的明确错误（立体声 / 浮点 wav 由上游 ffmpeg 保证不会出现，
 * 出现即视为契约破坏，报错而非静默降级）。
 */
export function parseWav16Mono(buf: Buffer): ParsedWav {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${WAV_FORMAT_ERROR}: not a RIFF/WAVE file`)
  }
  let fmt: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | null =
    null
  let data: Buffer | null = null
  let offset = 12
  // chunk 头 8 字节（id + u32le size），数据按 size 前进并按偶数对齐
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      if (size < 16 || body + 16 > buf.length) throw new Error(`${WAV_FORMAT_ERROR}: truncated fmt chunk`)
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14)
      }
    } else if (id === 'data') {
      const end = Math.min(body + size, buf.length)
      data = buf.subarray(body, end)
    }
    offset = body + size + (size % 2)
  }
  if (fmt === null) throw new Error(`${WAV_FORMAT_ERROR}: missing fmt chunk`)
  if (data === null) throw new Error(`${WAV_FORMAT_ERROR}: missing data chunk`)
  if (fmt.channels !== 1) {
    throw new Error(`${WAV_FORMAT_ERROR}: must be mono (got ${fmt.channels} channels)`)
  }
  if (fmt.audioFormat === 3) {
    throw new Error(`${WAV_FORMAT_ERROR}: must be PCM 16-bit (got IEEE float)`)
  }
  if (fmt.audioFormat !== 1) {
    throw new Error(`${WAV_FORMAT_ERROR}: must be PCM 16-bit (got format ${fmt.audioFormat})`)
  }
  if (fmt.bitsPerSample !== 16) {
    throw new Error(`${WAV_FORMAT_ERROR}: must be PCM 16-bit (got ${fmt.bitsPerSample}-bit)`)
  }
  if (fmt.sampleRate <= 0) throw new Error(`${WAV_FORMAT_ERROR}: invalid sample rate`)
  const count = Math.floor(data.length / 2)
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    samples[i] = (data.readInt16LE(i * 2) ?? 0) / 32768
  }
  return { sampleRate: fmt.sampleRate, samples, durationSeconds: count / fmt.sampleRate }
}

/**
 * 构造 OfflineRecognizer config（sherpa-onnx-node JSDoc/示例口径）：
 * - senseVoice：{ model, language, useInverseTextNormalization: 1 } + tokens；
 * - paraformer：{ paraformer: { model } } + tokens（语言固定中文，忽略 language）。
 * featConfig 16kHz / 80 维 mel；单线程 CPU（UI 层单并发队列，无需多线程抢核）。
 */
export function buildSherpaAsrConfig(opts: {
  engineId: SherpaAsrEngineId
  model: SherpaAsrModel
  /** 请求语言（RecognitionOptions.language）；sensevoice 不支持时收敛 auto */
  language: string
  sampleRate?: number
}): Record<string, unknown> {
  const modelConfig: Record<string, unknown> =
    opts.engineId === 'sensevoice'
      ? {
          senseVoice: {
            model: opts.model.model,
            language: SENSEVOICE_LANGUAGES.has(opts.language) ? opts.language : 'auto',
            useInverseTextNormalization: 1
          },
          tokens: opts.model.tokens
        }
      : {
          paraformer: { model: opts.model.model },
          tokens: opts.model.tokens
        }
  return {
    featConfig: { sampleRate: opts.sampleRate ?? DEFAULT_SAMPLE_RATE, featureDim: DEFAULT_FEATURE_DIM },
    modelConfig: {
      ...modelConfig,
      numThreads: 1,
      provider: 'cpu',
      debug: 0
    }
  }
}

/** sherpa-onnx-node 的最小结构（测试注入 fake；不依赖包内 .d.ts，包未提供） */
export interface SherpaOfflineStreamLike {
  acceptWaveform(obj: { samples: Float32Array; sampleRate: number }): void
}

export interface SherpaOfflineRecognizerLike {
  createStream(): SherpaOfflineStreamLike
  decode(stream: SherpaOfflineStreamLike): void
  getResult(stream: SherpaOfflineStreamLike): { text?: unknown; lang?: unknown }
}

export interface SherpaAsrModuleLike {
  OfflineRecognizer: new (config: Record<string, unknown>) => SherpaOfflineRecognizerLike
}

/** 默认加载器：动态 require 原生模块（首次识别时才触发，避免启动期加载 .node） */
function defaultLoadModule(): SherpaAsrModuleLike {
  const require = createRequire(import.meta.url)
  return require('sherpa-onnx-node') as SherpaAsrModuleLike
}

export interface SherpaAsrProviderDeps {
  engineId: SherpaAsrEngineId
  /** 模型根目录（dev: resources/models；生产: userData/aurora/models） */
  modelsDir: string
  /** 期望输入采样率（默认 16000；仅用于 featConfig，wav 实际采样率以解析结果为准） */
  sampleRate?: number
  /** 测试注入：加载 sherpa-onnx-node（默认 createRequire 动态 require） */
  loadModule?: () => SherpaAsrModuleLike
}

export function createSherpaAsrProvider(deps: SherpaAsrProviderDeps): RecognitionProvider {
  const engineId = deps.engineId
  const loadModule = deps.loadModule ?? defaultLoadModule
  const sampleRate = deps.sampleRate ?? DEFAULT_SAMPLE_RATE
  const label = engineId === 'sensevoice' ? 'SenseVoice' : 'Paraformer zh'

  /** 识别器缓存：构造代价高（加载 onnx），按 模型目录+语言 复用；单并发队列下无竞态 */
  let recognizer: SherpaOfflineRecognizerLike | null = null
  let recognizerKey: string | null = null

  function sensevoiceLanguageOf(language: string | undefined): string {
    return language !== undefined && SENSEVOICE_LANGUAGES.has(language) ? language : 'auto'
  }

  function getRecognizer(model: SherpaAsrModel, language: string): SherpaOfflineRecognizerLike {
    const key = `${engineId}|${model.dir}|${sensevoiceLanguageOf(language)}`
    if (recognizer !== null && recognizerKey === key) return recognizer
    const mod = loadModule()
    const config = buildSherpaAsrConfig({ engineId, model, language, sampleRate })
    recognizer = new mod.OfflineRecognizer(config)
    recognizerKey = key
    return recognizer
  }

  return {
    id: engineId as EngineId,
    label,
    approxTimeline: true,
    supports(options: RecognitionOptions): SupportCheck {
      if (options.engine !== engineId) {
        return { ok: false, reason: `sherpa asr provider (${engineId}) cannot run engine '${options.engine}'` }
      }
      if (findAsrModel(deps.modelsDir, engineId) === null) {
        return {
          ok: false,
          reason: `sherpa asr model missing: ${engineId} (expected ${join(deps.modelsDir, SHERPA_ASR_MODEL_DIR_NAMES[engineId][0] ?? engineId)})`
        }
      }
      return { ok: true }
    },
    async recognize(
      input: ProviderInput,
      ctx: RecognizeContext,
      opts?: ProviderRecognizeOptions
    ): Promise<TranscriptDoc> {
      if (input.kind !== 'media') {
        throw new Error(`sherpa asr provider only supports media input (got '${input.kind}')`)
      }
      const model = findAsrModel(deps.modelsDir, engineId)
      if (model === null) throw new Error(`sherpa asr model not found (${engineId})`)
      if (ctx.signal.aborted) throw new Error('canceled')

      const wav = parseWav16Mono(await readFile(input.path))
      if (ctx.signal.aborted) throw new Error('canceled')
      if (wav.samples.length === 0) return { version: 1, segments: [] }

      const language = opts?.language !== undefined && opts.language.length > 0 ? opts.language : 'auto'
      const active = getRecognizer(model, language)
      const stream = active.createStream()
      stream.acceptWaveform({ samples: wav.samples, sampleRate: wav.sampleRate })
      active.decode(stream)
      if (ctx.signal.aborted) throw new Error('canceled')
      const result = active.getResult(stream)
      const text = typeof result.text === 'string' ? result.text.trim() : ''
      ctx.onProgress(1)
      if (text.length === 0) return { version: 1, segments: [] }

      // R2：无词级时间戳 → 整段 0..duration，words=[]（interpolate 兜底）
      const segment: TranscriptSegment = {
        text,
        start: 0,
        end: wav.durationSeconds,
        words: []
      }
      return { version: 1, segments: [segment] }
    }
  }
}
