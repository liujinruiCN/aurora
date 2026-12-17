import type { RegisterResult } from './library'
import type { TranscriptDoc, TranscriptWord } from './transcript'

/**
 * TTS（Plan 3 T6）共享层：纯函数与 IPC 数据结构。
 *
 * 设计要点（Ruling Q5/Q17 文档化）：
 * - `distributeWordTimings` 是词时间轴唯一来源：CJK 逐字、拉丁按词切分，
 *   时长按字符数占比分摊（浮点秒，相邻 start == 前词 end，末词 end 精确落在 durationMs/1000）。
 * - 段落切分 `splitTtsSegments`：一行一段；超长行按句末标点，再按上限硬切。
 * - sherpa 模型目录约定（运行时激活判定，仅当目录内 onnx + tokens.txt 同时存在）：
 *   `<modelsDir>/tts-zh/`（首选，MeloTTS 中英语音包 tts-melo 解包内容，同目录服务
 *   zh/en/auto）或 `<modelsDir>/tts-sherpa/`（手动备用）；目录名同时记录在
 *   resources/bin/README.md。
 */

/** 合成请求支持的语言（IPC 运行时校验信封） */
export const TTS_LANGUAGES = ['auto', 'zh', 'en'] as const
export type TtsLanguage = (typeof TTS_LANGUAGES)[number]

/** tts:synthesize 入参 */
export interface TtsSynthesizeInput {
  /** 待合成文本（非空，≤20000 字符） */
  text: string
  language: TtsLanguage
  /** 标题提示；缺省取文本首行（截断 40 字符） */
  titleHint?: string
}

/**
 * tts:synthesize 返回：注册结果 + 合成出的 wav 路径 + 词级正文。
 * doc 供结果面板「TTS 合成后练习」直接 openTranscript（T8）。
 * degraded（Plan 4 T6 / Ruling R5）：sherpa worker 失败后本次请求已降级系统语音，
 * UI 据此提示「已降级为系统语音」。
 */
export type TtsSynthesizeResult = RegisterResult & {
  outputWavPath: string
  doc: TranscriptDoc
  degraded?: 'sapi'
}

/** CJK 判定（Han/假名/Hangul；与 interpolate/whisper provider 的口径一致） */
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const WHITESPACE = /\s/u

interface TtsToken {
  text: string
  /** 权重 = 该 token 的字符数（CJK 单字恒为 1） */
  weight: number
}

/**
 * 切分为计时 token：CJK（含假名/Hangul）逐字；其余连续非空白字符成词（标点随词）。
 * 空白不产生 token。
 */
function ttsTokens(text: string): TtsToken[] {
  const tokens: TtsToken[] = []
  let latin = ''
  const flush = (): void => {
    if (latin.length > 0) {
      tokens.push({ text: latin, weight: [...latin].length })
      latin = ''
    }
  }
  for (const char of text) {
    if (WHITESPACE.test(char)) {
      flush()
    } else if (CJK_CHAR.test(char)) {
      flush()
      tokens.push({ text: char, weight: 1 })
    } else {
      latin += char
    }
  }
  flush()
  return tokens
}

/** 计时权重：非空白字符数（与 ttsTokens 权重总和一致，用于段落间时长占比） */
export function ttsUnitCount(text: string): number {
  let count = 0
  for (const char of text) {
    if (!WHITESPACE.test(char)) count += 1
  }
  return count
}

/**
 * 按字符数占比把 durationMs 分给每个词/字（Ruling Q5）：
 * - CJK 逐字、拉丁按词（空白不参与计时）；
 * - 时长浮点秒；相邻 start == 前词 end（累计边界，无缝隙）；
 * - 首词 start = 0；末词 end 精确等于 durationMs / 1000；
 * - durationMs <= 0 时所有词 start/end 均为 0；空文本返回空数组。
 */
export function distributeWordTimings(text: string, durationMs: number): TranscriptWord[] {
  const tokens = ttsTokens(text)
  if (tokens.length === 0) return []
  const totalWeight = tokens.reduce((sum, token) => sum + token.weight, 0)
  const durationSec = Number.isFinite(durationMs) ? Math.max(0, durationMs) / 1000 : 0
  const words: TranscriptWord[] = []
  let previousEnd = 0
  let cumulative = 0
  tokens.forEach((token, index) => {
    cumulative += token.weight
    const isLast = index === tokens.length - 1
    const end =
      durationSec === 0
        ? 0
        : isLast
          ? durationSec
          : (cumulative * durationSec) / totalWeight
    words.push({ text: token.text, start: previousEnd, end })
    previousEnd = end
  })
  return words
}

/** 句末标点（分段切点）：CJK 与拉丁强标点；逗号/顿号不切，避免过碎 */
const SENTENCE_END = /[。！？；!?;.]/

/**
 * 文本 → 段列表：先按行，一行一段（去首尾空白、丢空行）；
 * 超过 maxChars 的行优先在句末标点处切，单句仍超长则按 maxChars 硬切，
 * 相邻短句贪心合并到上限内。返回的段文本保持原字符（不丢标点）。
 */
export function splitTtsSegments(text: string, maxChars = 60): string[] {
  const limit = Math.max(1, Math.floor(maxChars))
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const out: string[] = []
  for (const line of lines) {
    if ([...line].length <= limit) {
      out.push(line)
      continue
    }
    // 按句末标点切片（标点跟随前句）
    const pieces: string[] = []
    let current = ''
    for (const char of line) {
      current += char
      if (SENTENCE_END.test(char)) {
        pieces.push(current)
        current = ''
      }
    }
    if (current.length > 0) pieces.push(current)

    let buffer = ''
    const flush = (): void => {
      const trimmed = buffer.trim()
      if (trimmed.length > 0) out.push(trimmed)
      buffer = ''
    }
    for (const piece of pieces) {
      if ([...buffer].length + [...piece].length <= limit) {
        buffer += piece
        continue
      }
      flush()
      if ([...piece].length <= limit) {
        buffer = piece
        continue
      }
      // 单句仍超长：按上限硬切，余量留给后续合并
      const chars = [...piece]
      for (let offset = 0; offset + limit <= chars.length; offset += limit) {
        out.push(chars.slice(offset, offset + limit).join(''))
      }
      const rest = chars.slice(Math.floor(chars.length / limit) * limit).join('')
      buffer = rest
    }
    flush()
  }
  return out
}
