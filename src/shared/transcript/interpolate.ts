import type { TranscriptDoc, TranscriptSegment, TranscriptWord } from '../transcript'

/** CJK 字符（含假名、CJK 标点与全角形式）按单字成词，其余按空白分词 */
function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x2e80 && cp <= 0x30ff) || // CJK 部首/标点/假名
    (cp >= 0x3400 && cp <= 0x4dbf) || // 扩展 A
    (cp >= 0x4e00 && cp <= 0x9fff) || // 统一表意文字
    (cp >= 0xf900 && cp <= 0xfaff) || // 兼容表意文字
    (cp >= 0xff00 && cp <= 0xffef) // 全角/半角形式
  )
}

function tokenize(text: string): string[] {
  const tokens: string[] = []
  let buffer = ''
  const flush = (): void => {
    if (buffer.length > 0) {
      tokens.push(buffer)
      buffer = ''
    }
  }
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0
    if (/\s/.test(char)) {
      flush()
    } else if (isCjkCodePoint(cp)) {
      flush()
      tokens.push(char)
    } else {
      buffer += char
    }
  }
  flush()
  return tokens
}

/**
 * 为 words 为空的 segment 生成伪词：按字符数比例在 [start, end] 内分配时长，
 * 相邻词首尾相接（start = 前词 end，无缝隙），首词 start 对齐 segment.start，
 * 末词 end 对齐 segment.end。已有词或空文本的 segment 原样保留，不修改输入对象。
 */
export function interpolateWords(doc: TranscriptDoc): TranscriptDoc {
  const segments = doc.segments.map((segment) => interpolateSegment(segment))
  return { ...doc, segments }
}

function interpolateSegment(segment: TranscriptSegment): TranscriptSegment {
  if (segment.words.length > 0) return { ...segment }
  const tokens = tokenize(segment.text)
  if (tokens.length === 0) return { ...segment, words: [] }
  const totalChars = tokens.reduce((sum, token) => sum + token.length, 0)
  const duration = segment.end - segment.start
  let consumed = 0
  const words: TranscriptWord[] = tokens.map((token) => {
    const start = segment.start + (duration * consumed) / totalChars
    consumed += token.length
    const end = segment.start + (duration * consumed) / totalChars
    return { text: token, start, end }
  })
  // 锚定首末边界，消除浮点尾差
  words[0]!.start = segment.start
  words[words.length - 1]!.end = segment.end
  return { ...segment, words }
}
