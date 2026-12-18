import { describe, expect, it } from 'vitest'
import type { TranscriptDoc, TranscriptSegment } from '../src/shared/transcript'
import { assignSpeakers, type SpeakerTurn } from '../src/shared/transcript/speakers'

/**
 * assignSpeakers（Plan 6 T4 / issue #9）：段与 diarization turn 的时间重叠最大者获胜，
 * speaker 从 1 起（turn 原始编号 0 起）；平局取最小 speaker；无正重叠保持 undefined。
 */

function seg(start: number, end: number, text = `s${start}-${end}`): TranscriptSegment {
  return { text, start, end, words: [] }
}

function doc(...segments: TranscriptSegment[]): TranscriptDoc {
  return { version: 1, segments }
}

describe('assignSpeakers', () => {
  it('部分重叠：取重叠最大的 turn，speaker 映射为 1 起', () => {
    const turns: SpeakerTurn[] = [
      { start: 0, end: 4, speaker: 0 },
      { start: 4, end: 8, speaker: 1 }
    ]
    const next = assignSpeakers(doc(seg(3, 6), seg(0, 3), seg(5, 8)), turns)
    // 3..6 与 turn0 重叠 1s、与 turn1 重叠 2s → 说话人 2
    expect(next.segments[0]!.speaker).toBe(2)
    // 0..3 完全落在 turn0 → 说话人 1
    expect(next.segments[1]!.speaker).toBe(1)
    // 5..8 完全落在 turn1 → 说话人 2
    expect(next.segments[2]!.speaker).toBe(2)
  })

  it('平局取最小 speaker（与 turns 顺序无关）', () => {
    const turns: SpeakerTurn[] = [
      { start: 2, end: 5, speaker: 3 },
      { start: 0, end: 2, speaker: 1 }
    ]
    // 1..3 与两个 turn 各重叠 1s → 平局取 speaker 1（raw 1 → 1-based 2）
    const next = assignSpeakers(doc(seg(1, 3)), turns)
    expect(next.segments[0]!.speaker).toBe(2)
  })

  it('无正重叠（空白间隙/零长段）保持 undefined', () => {
    const turns: SpeakerTurn[] = [{ start: 0, end: 2, speaker: 0 }]
    const next = assignSpeakers(doc(seg(2, 4), seg(1, 1)), turns)
    expect(next.segments[0]!.speaker).toBeUndefined()
    expect(next.segments[1]!.speaker).toBeUndefined()
    expect('speaker' in next.segments[0]!).toBe(false)
  })

  it('多段多 turn：每段独立判定；turns 为空返回原文档', () => {
    const turns: SpeakerTurn[] = [
      { start: 0, end: 3, speaker: 0 },
      { start: 3, end: 6, speaker: 1 },
      { start: 6, end: 9, speaker: 0 }
    ]
    const next = assignSpeakers(doc(seg(0, 2.9), seg(3.1, 5.9), seg(6, 9)), turns)
    expect(next.segments.map((segment) => segment.speaker)).toEqual([1, 2, 1])
    const original = doc(seg(0, 2))
    expect(assignSpeakers(original, [])).toBe(original)
  })

  it('覆盖旧标记：新判定为无重叠时清除既有 speaker', () => {
    const previous: TranscriptSegment = { ...seg(5, 6), speaker: 2 }
    const next = assignSpeakers(doc(previous), [{ start: 0, end: 1, speaker: 0 }])
    expect(next.segments[0]!.speaker).toBeUndefined()
    expect(previous.speaker).toBe(2)
  })

  it('纯函数：不改动输入段、保留 words/文本/时间', () => {
    const input = doc(seg(0, 2, 'hello'))
    input.segments[0]!.words = [{ text: 'hello', start: 0, end: 2 }]
    const next = assignSpeakers(input, [{ start: 0, end: 2, speaker: 1 }])
    expect(next.segments[0]).toMatchObject({
      text: 'hello',
      start: 0,
      end: 2,
      speaker: 2,
      words: [{ text: 'hello', start: 0, end: 2 }]
    })
    expect(input.segments[0]!.speaker).toBeUndefined()
  })
})
