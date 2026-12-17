import { describe, expect, it } from 'vitest'
import { mergeWordWithNext, retimeWord, setWordText, shiftAllTimes, splitWord } from '../src/renderer/src/lib/teleprompter/edit'
import type { TranscriptDoc } from '../src/shared/transcript'

const make = (): TranscriptDoc => ({
  version: 1,
  segments: [{ text: 'ab cd ef', start: 0, end: 3, words: [
    { text: 'ab', start: 0, end: 1 }, { text: 'cd', start: 1, end: 2 }, { text: 'ef', start: 2, end: 3 }
  ] }]
})

describe('retimeWord', () => {
  it('钳制不越邻词', () => {
    const d = retimeWord(make(), 1, -5, 9)
    expect(d.segments[0]!.words[1]).toMatchObject({ start: 1, end: 2 })
  })
})

describe('setWordText', () => {
  it('改文本并同步段文本', () => {
    const d = setWordText(make(), 0, 'AB')
    expect(d.segments[0]!.words[0]!.text).toBe('AB')
    expect(d.segments[0]!.text).toBe('AB cd ef')
    expect(make().segments[0]!.words[0]!.text).toBe('ab') // 不改原对象
  })
})

describe('mergeWordWithNext', () => {
  it('合并文本与时间', () => {
    const d = mergeWordWithNext(make(), 0)
    const w = d.segments[0]!.words
    expect(w).toHaveLength(2)
    expect(w[0]).toMatchObject({ text: 'ab cd', start: 0, end: 2 })
  })
})

describe('splitWord', () => {
  it('按比例切时间，字符均分', () => {
    const d = splitWord(make(), 1, 0.5)
    const w = d.segments[0]!.words
    expect(w).toHaveLength(4)
    expect(w[1]!.end).toBeCloseTo(1.5)
    expect(w[2]!.start).toBeCloseTo(1.5)
  })
})

describe('shiftAllTimes', () => {
  it('全局平移且不出现负时间', () => {
    const d = shiftAllTimes(make(), 0.5)
    expect(d.segments[0]!.start).toBeCloseTo(0.5)
    const back = shiftAllTimes(make(), -99)
    expect(back.segments[0]!.start).toBe(0)
  })
})
