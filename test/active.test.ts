import { describe, expect, it } from 'vitest'
import { computeActive } from '../src/renderer/src/lib/teleprompter/active'
import type { TranscriptDoc } from '../src/shared/transcript'

const doc: TranscriptDoc = {
  version: 1,
  segments: [
    { text: 'ab cd', start: 1, end: 3, words: [ { text: 'ab', start: 1, end: 2 }, { text: 'cd', start: 2, end: 3 } ] },
    { text: 'ef', start: 3, end: 4, words: [ { text: 'ef', start: 3, end: 4 } ] }
  ]
}

describe('computeActive', () => {
  it('偏移按毫秒叠加', () => {
    expect(computeActive(doc, 0, 1.5).wordIndex).toBe(0)
    expect(computeActive(doc, -1000, 2.5).wordIndex).toBe(0) // 2.5-1=1.5s → 词0
    expect(computeActive(doc, 1000, 1.5).wordIndex).toBe(1)  // 1.5+1=2.5s → 词1
  })
  it('词内进度与边界', () => {
    expect(computeActive(doc, 0, 1.5).wordProgress).toBeCloseTo(0.5)
    expect(computeActive(doc, 0, 0).wordIndex).toBe(0)
    expect(computeActive(doc, 0, 99).wordIndex).toBe(2)
    expect(computeActive(doc, 0, 3.2).segIndex).toBe(1)
  })
  it('无词文档返回哨兵值', () => {
    const empty: TranscriptDoc = { version: 1, segments: [{ text: 'x', start: 0, end: 1, words: [] }] }
    expect(computeActive(empty, 0, 0.5)).toEqual({ segIndex: 0, wordIndex: -1, wordProgress: 0 })
  })
})
