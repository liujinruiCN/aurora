import type { TranscriptDoc, TranscriptSegment, TranscriptWord } from '@shared/transcript'

/**
 * 词级编辑纯函数集（Plan 2 §5.4 / T11）：全部返回新 doc，不改入参对象。
 * 词索引 `wi` 与舞台 `data-wi` 一致：`flattenWords` 的全局时间序（同 start 保持段内原顺序）。
 * 所有变更后同步 `segment.text = segment.words.map((w) => w.text).join(' ')`。
 */

interface WordLocation {
  segIndex: number
  wordIndex: number
  start: number
}

/** 全局词索引 → (segment, 段内词) 位置，排序规则与 flattenWords 完全一致（稳定按 start 升序）。 */
function locateWords(doc: TranscriptDoc): WordLocation[] {
  const all: WordLocation[] = []
  doc.segments.forEach((segment, segIndex) => {
    segment.words.forEach((word, wordIndex) => {
      all.push({ segIndex, wordIndex, start: word.start })
    })
  })
  return all.sort((a, b) => a.start - b.start)
}

function cloneDoc(doc: TranscriptDoc): TranscriptDoc {
  return structuredClone(doc)
}

/** 段文本按词重算；段起止收敛到词的真实范围（无词的段保持原时间）。 */
function syncSegment(segment: TranscriptSegment): void {
  segment.text = segment.words.map((word) => word.text).join(' ')
  if (segment.words.length === 0) return
  let start = Infinity
  let end = -Infinity
  for (const word of segment.words) {
    start = Math.min(start, word.start)
    end = Math.max(end, word.end)
  }
  segment.start = start
  segment.end = end
}

/**
 * 重打单个词的时间。同段相邻词边界不重叠：start 钳制在 [前词 end, 后词 start]，
 * end 钳制在 [start, 后词 start]；跨段不钳制。负时间一律收敛到 0。
 */
export function retimeWord(
  doc: TranscriptDoc,
  wi: number,
  start: number,
  end: number
): TranscriptDoc {
  const next = cloneDoc(doc)
  const loc = locateWords(next)[wi]
  if (!loc || !Number.isFinite(start) || !Number.isFinite(end)) return next

  const segment = next.segments[loc.segIndex]!
  const word = segment.words[loc.wordIndex]!
  const prevEnd = loc.wordIndex > 0 ? segment.words[loc.wordIndex - 1]!.end : -Infinity
  const nextStart =
    loc.wordIndex < segment.words.length - 1 ? segment.words[loc.wordIndex + 1]!.start : Infinity

  const lower = Math.max(prevEnd, 0)
  const clampedStart = Math.min(Math.max(start, lower), nextStart)
  const clampedEnd = Math.max(Math.min(end, nextStart), clampedStart)
  word.start = clampedStart
  word.end = clampedEnd
  syncSegment(segment)
  return next
}

/** 替换词文本（trim 后为空则不改），并同步段文本。 */
export function setWordText(doc: TranscriptDoc, wi: number, text: string): TranscriptDoc {
  const next = cloneDoc(doc)
  const loc = locateWords(next)[wi]
  if (!loc) return next
  const trimmed = text.trim()
  if (trimmed.length === 0) return next

  const segment = next.segments[loc.segIndex]!
  segment.words[loc.wordIndex]!.text = trimmed
  syncSegment(segment)
  return next
}

/**
 * 与同段下一个词合并：文本按空格拼接并去重空白，时间取 prev.start → next.end。
 * 段内没有下一个词时返回未变更的克隆。
 */
export function mergeWordWithNext(doc: TranscriptDoc, wi: number): TranscriptDoc {
  const next = cloneDoc(doc)
  const loc = locateWords(next)[wi]
  if (!loc) return next

  const segment = next.segments[loc.segIndex]!
  const first = segment.words[loc.wordIndex]!
  const second = segment.words[loc.wordIndex + 1]
  if (!second) return next

  first.text = `${first.text} ${second.text}`.replace(/\s+/g, ' ').trim()
  first.end = Math.max(first.start, second.end)
  delete first.conf
  segment.words.splice(loc.wordIndex + 1, 1)
  syncSegment(segment)
  return next
}

/**
 * 按字符占比一分为二：文本用 Array.from 码点切分（代理对安全，两侧至少各留 1 个字符），
 * 时间按同一比例切分。单字符词不拆分，返回未变更的克隆。
 */
export function splitWord(doc: TranscriptDoc, wi: number, atRatio = 0.5): TranscriptDoc {
  const next = cloneDoc(doc)
  const loc = locateWords(next)[wi]
  if (!loc) return next

  const segment = next.segments[loc.segIndex]!
  const word = segment.words[loc.wordIndex]!
  const chars = Array.from(word.text)
  if (chars.length < 2) return next

  const ratio = Math.min(Math.max(Number.isFinite(atRatio) ? atRatio : 0.5, 0), 1)
  const cut = Math.min(Math.max(Math.round(chars.length * ratio), 1), chars.length - 1)
  const mid = word.start + (word.end - word.start) * ratio

  const head: TranscriptWord = {
    text: chars.slice(0, cut).join(''),
    start: word.start,
    end: mid
  }
  const tail: TranscriptWord = {
    text: chars.slice(cut).join(''),
    start: mid,
    end: word.end
  }
  if (word.conf !== undefined) {
    head.conf = word.conf
    tail.conf = word.conf
  }
  segment.words.splice(loc.wordIndex, 1, head, tail)
  syncSegment(segment)
  return next
}

/**
 * 全局时间平移：每个 segment 与 word 的 start/end 同加 deltaSec，负值收敛到 0。
 * 收敛是单调映射，因此时间序保持不变。
 */
export function shiftAllTimes(doc: TranscriptDoc, deltaSec: number): TranscriptDoc {
  const next = cloneDoc(doc)
  if (!Number.isFinite(deltaSec)) return next
  const shift = (t: number): number => Math.max(0, t + deltaSec)
  for (const segment of next.segments) {
    segment.start = shift(segment.start)
    segment.end = shift(segment.end)
    for (const word of segment.words) {
      word.start = shift(word.start)
      word.end = shift(word.end)
    }
  }
  return next
}
