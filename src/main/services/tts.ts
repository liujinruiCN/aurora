import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { TtsProvider } from '@shared/providers'
import type { TranscriptDoc, TranscriptSegment, TranscriptWord } from '@shared/transcript'
import { distributeWordTimings, splitTtsSegments, ttsUnitCount } from '@shared/tts'
import { findSherpaModelDir } from './providers/tts-sherpa'

/**
 * TTS 合成服务（Plan 3 T6）：文本 → wav + 词级时间轴（提词器可直接复用）。
 *
 * Provider 选择（Ruling Q17）：sherpa 优先（运行时判定 `<modelsDir>/tts-zh|tts-sherpa`
 * 内 onnx + tokens.txt 是否就绪）→ SAPI 保底 → 都不可用抛 `tts unavailable`。
 *
 * 词时间轴规则（Ruling Q5）：`distributeWordTimings` 按字符占比切分；本服务负责
 * 段落级切分（一行一段，超长行按句末标点切）与段间时长按字符占比分摊，
 * 段内词时间偏移到段起点，保证跨段首尾相接（start == 前词 end）。
 *
 * wav 产物：`<tmpDir>/<sha256(provider|language|text)>.wav`（main 接线时 tmpDir 为
 * userData/cache/tts，即 brief 约定的 cache/tts/<hash>.wav）；同一文本重复合成命中
 * 同一路径，记录可长期引用。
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
}

export interface TtsSynthesis {
  wavPath: string
  durationMs: number
  doc: TranscriptDoc
}

export interface TtsService {
  /** 当前语言下的 provider 选择（sherpa 优先 → sapi → throw tts unavailable） */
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
  /** sherpa 运行时激活：provider 已接线且模型目录就绪（每次调用都判定，用户可后置模型） */
  function sherpaActive(): boolean {
    return deps.sherpa !== undefined && findSherpaModelDir(deps.modelsDir) !== null
  }

  function pickProvider(_language: string): TtsProvider {
    if (sherpaActive()) return deps.sherpa as TtsProvider
    if (deps.sapi) return deps.sapi
    throw new Error('tts unavailable')
  }

  async function synthesize(text: string, opts: { language: string }): Promise<TtsSynthesis> {
    const trimmed = text.trim()
    if (trimmed.length === 0) throw new Error('empty text')
    const provider = pickProvider(opts.language)
    await mkdir(deps.tmpDir, { recursive: true })
    const hash = createHash('sha256')
      .update(`${provider.id}\n${opts.language}\n${trimmed}`, 'utf8')
      .digest('hex')
    const wavPath = join(deps.tmpDir, `${hash}.wav`)
    const result = await provider.synthesize(trimmed, { language: opts.language, wavPath })
    const durationMs =
      Number.isFinite(result.durationMs) && result.durationMs > 0
        ? Math.round(result.durationMs)
        : 0
    return { wavPath: result.wavPath, durationMs, doc: buildTtsDoc(trimmed, durationMs, opts.language) }
  }

  return { pickProvider, synthesize }
}
