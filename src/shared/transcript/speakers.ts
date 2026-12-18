import type { TranscriptDoc, TranscriptSegment } from '../transcript'

/**
 * 说话人分离标注（Plan 6 T4 / issue #9，Ruling U4）：
 * diarization 在 RecognitionService 层（stt 成功后）运行，turn 的 speaker 为分离器
 * 原始编号（sherpa-onnx OfflineSpeakerDiarization 输出 0 起）；写入转写段时 +1 变
 * 1 起（UI/导出统一「说话人 N」）。
 */

/** diarization turn（秒） */
export interface SpeakerTurn {
  start: number
  end: number
  /** 分离器原始说话人编号（0 起） */
  speaker: number
}

/** 段与 turn 的时间重叠（秒；无重叠为 0） */
function overlapOf(segment: TranscriptSegment, turn: SpeakerTurn): number {
  return Math.max(0, Math.min(segment.end, turn.end) - Math.max(segment.start, turn.start))
}

/**
 * 按时间重叠把 speaker 标注到每个段（纯函数，不改动输入）：
 * - 每段取与其正重叠最大的 turn；平局取最小 speaker；
 * - 最大重叠 ≤ 0（落在静音间隙、零长段）→ 不写 speaker（清除既有标记）；
 * - 返回新文档/新段对象；turns 为空时原样返回输入文档。
 */
export function assignSpeakers(doc: TranscriptDoc, turns: readonly SpeakerTurn[]): TranscriptDoc {
  if (turns.length === 0) return doc
  const segments = doc.segments.map((segment) => {
    const next: TranscriptSegment = {
      text: segment.text,
      start: segment.start,
      end: segment.end,
      words: segment.words
    }
    let bestSpeaker: number | null = null
    let bestOverlap = 0
    for (const turn of turns) {
      const overlap = overlapOf(segment, turn)
      if (overlap <= 0) continue
      if (
        bestSpeaker === null ||
        overlap > bestOverlap ||
        (overlap === bestOverlap && turn.speaker < bestSpeaker)
      ) {
        bestSpeaker = turn.speaker
        bestOverlap = overlap
      }
    }
    if (bestSpeaker !== null) next.speaker = bestSpeaker + 1
    return next
  })
  return { ...doc, segments }
}
