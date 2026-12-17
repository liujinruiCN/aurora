import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { TtsProvider } from '@shared/providers'
import type { TranscriptDoc, TranscriptSegment, TranscriptWord } from '@shared/transcript'
import { distributeWordTimings, splitTtsSegments, ttsUnitCount } from '@shared/tts'
import { findSherpaModelDir, SHERPA_WORKER_FAILED } from './providers/tts-sherpa'

/**
 * TTS 合成服务（Plan 3 T6 + Plan 4 T6 + Plan 5 T3）：
 * 文本 → wav + 词级时间轴（提词器可直接复用）。
 *
 * Provider 选择（Ruling Q17 / Plan 5 T3 I1）：sherpa 优先（运行时判定
 * `<modelsDir>/tts-zh|tts-sherpa` 内 onnx + tokens.txt 是否就绪）→ SAPI 保底 →
 * 都不可用抛 `tts unavailable`。接通 MeloTTS zh_en 语音包后 sherpa 同时服务
 * zh / en / auto（模型中英混读），**语言不再参与 provider 选择**；`pickProvider`
 * 与 `synthesize` 的 language 参数仅为 API 兼容与 wav 缓存命名保留。
 *
 * Worker 降级（Ruling R5）：sherpa provider 抛含 `sherpa-worker-failed` 的错误时，
 * 对**本次请求**降级 SAPI 并在返回值上带 `degraded: 'sapi'`（IPC 透传给 UI 提示）；
 * 其余错误照常抛出。
 *
 * 词时间轴规则（Ruling Q5）：`distributeWordTimings` 按字符占比切分；本服务负责
 * 段落级切分（一行一段，超长行按句末标点切）与段间时长按字符占比分摊，
 * 段内词时间偏移到段起点，保证跨段首尾相接（start == 前词 end）。
 *
 * wav 产物：`<tmpDir>/<sha256(provider|language|text)>.wav`（main 接线时 tmpDir 为
 * userData/cache/tts，即 brief 约定的 cache/tts/<hash>.wav）；同一文本重复合成命中
 * 同一路径，记录可长期引用。hash 含**实际** provider id：降级到 SAPI 的产物
 * 落在 sapi 命名空间，不会与 sherpa 产物混淆。
 */

export interface TtsServiceDeps {
  /** 模型根目录（sherpa 激活判定用） */
  modelsDir: string
  /** wav 输出目录（cache/tts） */
  tmpDir: string
  /** ffprobe.exe 绝对路径（供 main 构造 provider 使用；服务本身不直接探测） */
  ffprobeBin: string
  /** SAPI 保底 provider（始终可用，Ruling Q17） */
  sapi?: TtsProvider
  /** sherpa provider（仅在模型目录就绪时被选中） */
  sherpa?: TtsProvider
  /**
   * Ruling R8：Electron 运行时的 N-API 禁止 napi_create_external_arraybuffer，
   * sherpa-onnx 的 TTS generate() 会因此在 Electron 内必然失败（"External buffers
   * are not allowed"），故 Electron 桌面内 TTS 固定走 SAPI；sherpa 路径保留给
   * 非 Electron 运行时（node/vitest）与未来内核替换。默认按 process.versions.electron 判定。
   */
  electronRuntime?: boolean
}

export interface TtsSynthesis {
  wavPath: string
  durationMs: number
  doc: TranscriptDoc
  /** 本次请求 sherpa worker 失败后降级 SAPI 的标记（Ruling R5） */
  degraded?: 'sapi'
}

export interface TtsService {
  /**
   * 当前 provider 选择（sherpa 优先 → sapi → throw tts unavailable）。
   * `language` 仅为 API 兼容保留：MeloTTS zh_en 同目录服务中英两语，
   * sherpa 激活即对 zh / en / auto 一律返回 sherpa；sapi 仅在 sherpa 未激活时回退。
   */
  pickProvider(language: string): TtsProvider
  synthesize(text: string, opts: { language: string }): Promise<TtsSynthesis>
}

/**
 * 由文本与总时长构建带词时间的 TranscriptDoc：
 * - 段落 = splitTtsSegments 结果；每段时长 = 该段非空白字符数 / 全文总数 × 总时长；
 * - 段内词时间用 distributeWordTimings 生成后平移段起点；
 * - 段首词 start == 前段末词 end（严格相等），全文末词 end == durationMs/1000。
 */
export function buildTtsDoc(text: string, durationMs: number, language: string): TranscriptDoc {
  const segmentTexts = splitTtsSegments(text)
  const weights = segmentTexts.map((segmentText) => ttsUnitCount(segmentText))
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)
  const durationSec = Number.isFinite(durationMs) ? Math.max(0, durationMs) / 1000 : 0
  const segments: TranscriptSegment[] = []
  let segmentStart = 0
  let cumulative = 0
  segmentTexts.forEach((segmentText, index) => {
    cumulative += weights[index] ?? 0
    const isLast = index === segmentTexts.length - 1
    const segmentEnd =
      durationSec === 0
        ? segmentStart
        : isLast
          ? durationSec
          : (cumulative * durationSec) / totalWeight
    const words: TranscriptWord[] = distributeWordTimings(
      segmentText,
      Math.max(0, segmentEnd - segmentStart) * 1000
    ).map((word) => ({ ...word, start: word.start + segmentStart, end: word.end + segmentStart }))
    const lastWord = words[words.length - 1]
    if (lastWord) lastWord.end = segmentEnd // 消除浮点累计误差，保证跨段严格相接
    segments.push({ text: segmentText, start: segmentStart, end: segmentEnd, words })
    segmentStart = segmentEnd
  })
  return language.length > 0
    ? { version: 1, language, segments }
    : { version: 1, segments }
}

/** 流式 sha256（wav 通常很小，但保持与识别管线一致的实现） */
export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk: Buffer) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })
}

export function createTtsService(deps: TtsServiceDeps): TtsService {
  const electronRuntime = deps.electronRuntime ?? (process.versions.electron !== undefined)

  /** sherpa 运行时激活：非 Electron 运行时 + provider 已接线 + 模型目录就绪 */
  function sherpaActive(): boolean {
    if (electronRuntime) return false
    return deps.sherpa !== undefined && findSherpaModelDir(deps.modelsDir) !== null
  }

  function pickProvider(_language: string): TtsProvider {
    // Plan 5 T3：MeloTTS zh_en 中英混读 → 语言不参与选择（参数仅保留 API 兼容）。
    if (sherpaActive()) return deps.sherpa as TtsProvider
    if (deps.sapi) return deps.sapi
    throw new Error('tts unavailable')
  }

  /** 用指定 provider 合成一次：wav 缓存名含 provider id（降级产物落 sapi 命名空间） */
  async function synthesizeWith(
    provider: TtsProvider,
    text: string,
    language: string
  ): Promise<TtsSynthesis> {
    const hash = createHash('sha256')
      .update(`${provider.id}\n${language}\n${text}`, 'utf8')
      .digest('hex')
    const wavPath = join(deps.tmpDir, `${hash}.wav`)
    const result = await provider.synthesize(text, { language, wavPath })
    const durationMs =
      Number.isFinite(result.durationMs) && result.durationMs > 0
        ? Math.round(result.durationMs)
        : 0
    return { wavPath: result.wavPath, durationMs, doc: buildTtsDoc(text, durationMs, language) }
  }

  async function synthesize(text: string, opts: { language: string }): Promise<TtsSynthesis> {
    const trimmed = text.trim()
    if (trimmed.length === 0) throw new Error('empty text')
    const provider = pickProvider(opts.language)
    await mkdir(deps.tmpDir, { recursive: true })
    try {
      return await synthesizeWith(provider, trimmed, opts.language)
    } catch (err) {
      // Ruling R5：sherpa worker 失败 → 本次请求降级 SAPI（带 degraded 标记）；
      // 其余错误（含无 SAPI 可退）原样抛出。
      const message = err instanceof Error ? err.message : String(err)
      if (
        provider.id === 'sherpa' &&
        deps.sapi !== undefined &&
        message.includes(SHERPA_WORKER_FAILED)
      ) {
        console.error('[tts] sherpa worker failed; degrading to sapi:', message)
        const fallback = await synthesizeWith(deps.sapi, trimmed, opts.language)
        return { ...fallback, degraded: 'sapi' }
      }
      throw err
    }
  }

  return { pickProvider, synthesize }
}
