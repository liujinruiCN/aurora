import { describe, expect, it } from 'vitest'
import type { TranscriptDoc } from '../src/shared/transcript'
import { splitDocToWords } from '../src/shared/transcript/split-words'

function doc(): TranscriptDoc {
  return {
    version: 1,
    language: 'en',
    segments: [
      {
        text: 'Hello world',
        start: 0,
        end: 2,
        words: [
          { text: 'Hello', start: 0, end: 0.8, conf: 0.9 },
          { text: 'world', start: 0.8, end: 2, conf: 0.5, uncertain: true }
        ]
      },
      {
        text: '你好。',
        start: 2,
        end: 3,
        words: [
          { text: '你', start: 2, end: 2.5 },
          { text: '好。', start: 2.5, end: 3 }
        ]
      }
    ]
  }
}

describe('splitDocToWords', () => {
  it('每词一段：段数 = 总词数，时序与版本/语言保留', () => {
    const input = doc()
    const split = splitDocToWords(input)
    const totalWords = input.segments.reduce((sum, segment) => sum + segment.words.length, 0)
    expect(split.segments).toHaveLength(totalWords)
    expect(split.version).toBe(1)
    expect(split.language).toBe('en')
    // 展平顺序与原文一致（文档顺序、段内顺序）
    const expected = input.segments.flatMap((segment) => segment.words)
    expect(split.segments.map((segment) => segment.words[0]!.text)).toEqual(
      expected.map((word) => word.text)
    )
  })

  it('段文本同步词文本、起止时间取自词、词对象字段原样保留', () => {
    const input = doc()
    const split = splitDocToWords(input)
    expect(split.segments.map((segment) => segment.text)).toEqual([
      'Hello',
      'world',
      '你',
      '好。'
    ])
    expect(split.segments.map((segment) => [segment.start, segment.end])).toEqual([
      [0, 0.8],
      [0.8, 2],
      [2, 2.5],
      [2.5, 3]
    ])
    // 每段恰好包含该词自身；conf/uncertain 不丢失
    expect(split.segments[0]!.words).toEqual([{ text: 'Hello', start: 0, end: 0.8, conf: 0.9 }])
    expect(split.segments[1]!.words).toEqual([
      { text: 'world', start: 0.8, end: 2, conf: 0.5, uncertain: true }
    ])
  })

  it('不修改原文档（纯函数）', () => {
    const input = doc()
    const snapshot = JSON.parse(JSON.stringify(input)) as TranscriptDoc
    splitDocToWords(input)
    expect(input).toEqual(snapshot)
  })

  it('无词段（text/ocr 导入）原样保留，不因切分丢内容', () => {
    const input: TranscriptDoc = {
      version: 1,
      segments: [
        { text: 'line without words', start: 0, end: 0, words: [] },
        {
          text: 'sine wave',
          start: 1,
          end: 2,
          words: [{ text: 'sine', start: 1, end: 2 }]
        }
      ]
    }
    const split = splitDocToWords(input)
    expect(split.segments).toHaveLength(2)
    expect(split.segments[0]).toEqual(input.segments[0])
    expect(split.segments[1]).toEqual({
      text: 'sine',
      start: 1,
      end: 2,
      words: [{ text: 'sine', start: 1, end: 2 }]
    })
  })

  it('空文档原样返回（新对象、空段表）', () => {
    const split = splitDocToWords({ version: 1, segments: [] })
    expect(split).toEqual({ version: 1, segments: [] })
  })

  it('说话人标记随词段传递（Plan 6 T4：wordSplit 不丢 speaker）', () => {
    const input = doc()
    input.segments[0]!.speaker = 1
    input.segments[1]!.speaker = 2
    const split = splitDocToWords(input)
    expect(split.segments.map((segment) => segment.speaker)).toEqual([1, 1, 2, 2])
    expect(input.segments[0]!.speaker).toBe(1)
  })
})
