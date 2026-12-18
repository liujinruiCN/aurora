/** 词级转写模型：时间单位为秒 */
export interface TranscriptWord {
  text: string
  start: number
  end: number
  /** 识别置信度（0..1），伪词内插时不填 */
  conf?: number
  /** 低置信标记（markUncertain 写出，仅用于 UI 呈现；解析器不设置） */
  uncertain?: boolean
}

export interface TranscriptSegment {
  text: string
  start: number
  end: number
  words: TranscriptWord[]
  /**
   * 说话人编号（1 起；Plan 6 T4 / issue #9）：diarization 未开启、模型缺失或该段
   * 与任何 turn 无正重叠时为 undefined。writer 在 srt/vtt 前缀 `[说话人 N] `。
   */
  speaker?: number
}

export interface TranscriptDoc {
  version: 1
  language?: string
  segments: TranscriptSegment[]
}

/**
 * 按时间序展平所有 segment 的词。
 * 排序稳定：start 相同的词保持段内原有顺序。
 */
export function flattenWords(doc: TranscriptDoc): TranscriptWord[] {
  const words = doc.segments.flatMap((segment) => segment.words)
  return words.sort((a, b) => a.start - b.start)
}

/**
 * 二分查找覆盖时刻 t 的词下标。
 * t 在首词 start 之前返回 0；t 在末词 end 之后返回 length-1；空表返回 -1。
 */
export function findWordIndex(words: TranscriptWord[], t: number): number {
  if (words.length === 0) return -1
  let lo = 0
  let hi = words.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (words[mid]!.start <= t) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return lo
}
