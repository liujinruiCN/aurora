import { flattenWords, findWordIndex } from '@shared/transcript'
import type { TranscriptDoc } from '@shared/transcript'

export interface ActiveWordState {
  /** 当前词所在 segment 下标；无 segment 时为 -1。 */
  segIndex: number
  /** `flattenWords` 上的全局词索引；无词时为 -1。 */
  wordIndex: number
  /** 当前词内进度（0..1，clamp）。 */
  wordProgress: number
}

export interface FlattenedDoc {
  /** 按时间序（稳定）展平的全部词。 */
  words: ReturnType<typeof flattenWords>
  /** 全局词索引 → segment 下标。 */
  segOf: number[]
  /** segment 下标 → 该段的全局词索引（保持全局时间序）。 */
  segWords: number[][]
  /** 各 segment 起始秒（无词文档定位用）。 */
  segmentStarts: number[]
}

let cache: { doc: TranscriptDoc; flat: FlattenedDoc } | null = null

/**
 * 以 doc 引用为 memo key 的展平缓存（rAF 每帧调用 computeActive 不重复排序）。
 * 词与 segment 的映射按词的引用身份排队分配，与 flattenWords 的稳定排序一致。
 */
export function flattenDoc(doc: TranscriptDoc): FlattenedDoc {
  if (cache && cache.doc === doc) return cache.flat

  const words = flattenWords(doc)
  const queues = new Map<(typeof words)[number], number[]>()
  doc.segments.forEach((segment, segIndex) => {
    for (const word of segment.words) {
      const queue = queues.get(word)
      if (queue) queue.push(segIndex)
      else queues.set(word, [segIndex])
    }
  })
  const segOf = words.map((word) => {
    const queue = queues.get(word)
    return queue && queue.length > 0 ? queue.shift()! : 0
  })
  const segWords = doc.segments.map(() => [] as number[])
  segOf.forEach((segIndex, wordIndex) => {
    const bucket = segWords[segIndex]
    if (bucket) bucket.push(wordIndex)
  })

  const flat: FlattenedDoc = {
    words,
    segOf,
    segWords,
    segmentStarts: doc.segments.map((segment) => segment.start)
  }
  cache = { doc, flat }
  return flat
}

/** 二分查找覆盖时刻 t 的 segment 下标：t 在首段之前取 0，空文档返回 -1。 */
function findSegmentIndex(starts: number[], t: number): number {
  if (starts.length === 0) return -1
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid]! <= t) lo = mid
    else hi = mid - 1
  }
  return lo
}

/**
 * 计算时刻 t（秒）对应的活动词。偏移按毫秒叠加：先算 t + offsetMs/1000。
 * 无词返回 wordIndex -1；wordProgress = clamp((t' - start) / (end - start), 0, 1)。
 */
export function computeActive(doc: TranscriptDoc, offsetMs: number, t: number): ActiveWordState {
  const { words, segOf, segmentStarts } = flattenDoc(doc)
  const shifted = t + (Number.isFinite(offsetMs) ? offsetMs : 0) / 1000

  if (words.length === 0) {
    return { segIndex: findSegmentIndex(segmentStarts, shifted), wordIndex: -1, wordProgress: 0 }
  }

  const wordIndex = findWordIndex(words, shifted)
  const word = words[wordIndex]!
  const span = word.end - word.start
  const wordProgress =
    span > 0
      ? Math.min(Math.max((shifted - word.start) / span, 0), 1)
      : shifted >= word.start
        ? 1
        : 0
  return { segIndex: segOf[wordIndex] ?? 0, wordIndex, wordProgress }
}
