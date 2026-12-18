import type { TranscriptDoc, TranscriptSegment, TranscriptWord } from '../transcript'

const INVALID_MESSAGE = 'invalid transcript json'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function validateWord(raw: unknown): TranscriptWord {
  if (!isRecord(raw)) throw new Error(INVALID_MESSAGE)
  const { text, start, end, conf, uncertain } = raw
  if (typeof text !== 'string' || !isFiniteNumber(start) || !isFiniteNumber(end)) {
    throw new Error(INVALID_MESSAGE)
  }
  if (conf !== undefined && !isFiniteNumber(conf)) throw new Error(INVALID_MESSAGE)
  if (uncertain !== undefined && typeof uncertain !== 'boolean') throw new Error(INVALID_MESSAGE)
  const word: TranscriptWord = { text, start, end }
  if (conf !== undefined) word.conf = conf
  if (uncertain !== undefined) word.uncertain = uncertain
  return word
}

function validateSegment(raw: unknown): TranscriptSegment {
  if (!isRecord(raw)) throw new Error(INVALID_MESSAGE)
  const { text, start, end, words, speaker } = raw
  if (typeof text !== 'string' || !isFiniteNumber(start) || !isFiniteNumber(end) || !Array.isArray(words)) {
    throw new Error(INVALID_MESSAGE)
  }
  // Plan 6 T4：speaker 可选，1 起整数（0/负数/小数/字符串一律拒绝）
  if (speaker !== undefined && (typeof speaker !== 'number' || !Number.isInteger(speaker) || speaker < 1)) {
    throw new Error(INVALID_MESSAGE)
  }
  const segment: TranscriptSegment = { text, start, end, words: words.map(validateWord) }
  if (speaker !== undefined) segment.speaker = speaker
  return segment
}

/**
 * 严格解析 version 1 转写 JSON 文档。
 * 校验 version === 1、segments 为数组、每段文本/时间合法、词结构与有限数值；
 * 任何非法结构统一抛 `Error('invalid transcript json')`。
 */
export function parseJson(input: string): TranscriptDoc {
  let raw: unknown
  try {
    raw = JSON.parse(input)
  } catch {
    throw new Error(INVALID_MESSAGE)
  }
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.segments)) {
    throw new Error(INVALID_MESSAGE)
  }
  const language = raw.language
  if (language !== undefined && typeof language !== 'string') throw new Error(INVALID_MESSAGE)
  const segments = raw.segments.map(validateSegment)
  return language === undefined ? { version: 1, segments } : { version: 1, language, segments }
}
