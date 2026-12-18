import { describe, expect, it } from 'vitest'
import { parseSrt, parseVtt } from '../src/shared/transcript/parse-srt'
import { parseJson } from '../src/shared/transcript/parse-json'
import { interpolateWords } from '../src/shared/transcript/interpolate'
import { flattenWords, findWordIndex } from '../src/shared/transcript'

const SRT = `1
00:00:01,000 --> 00:00:03,500
Hello world
second line

2
00:00:04,000 --> 00:00:06,000
How are you
`

describe('parseSrt', () => {
  it('解析 cue 时间与多行文本', () => {
    const doc = parseSrt(SRT)
    expect(doc.segments).toHaveLength(2)
    expect(doc.segments[0]).toMatchObject({ start: 1, end: 3.5, text: 'Hello world\nsecond line', words: [] })
    expect(doc.segments[1]!.start).toBe(4)
  })
})

describe('parseVtt', () => {
  it('容忍 WEBVTT 头与 MM:SS.mmm', () => {
    const doc = parseVtt(`WEBVTT\n\n00:01.000 --> 00:02.500\nHi there\n`)
    expect(doc.segments[0]).toMatchObject({ start: 1, end: 2.5, text: 'Hi there' })
  })
})

describe('parseJson', () => {
  it('接受合法文档并拒绝非法结构', () => {
    const ok = parseJson(JSON.stringify({ version: 1, segments: [{ text: 'a', start: 0, end: 1, words: [] }] }))
    expect(ok.version).toBe(1)
    expect(() => parseJson('{"version":2,"segments":[]}')).toThrow('invalid transcript json')
  })

  it('保留词级 uncertain 标记（markUncertain 落盘后回读）', () => {
    const ok = parseJson(
      JSON.stringify({
        version: 1,
        segments: [
          {
            text: 'a',
            start: 0,
            end: 1,
            words: [
              { text: 'a', start: 0, end: 0.5, conf: 0.3, uncertain: true },
              { text: 'b', start: 0.5, end: 1, conf: 0.9 }
            ]
          }
        ]
      })
    )
    const words = ok.segments[0]!.words
    expect(words[0]).toMatchObject({ text: 'a', conf: 0.3, uncertain: true })
    expect(words[1]!.uncertain).toBeUndefined()
    expect(() =>
      parseJson(
        JSON.stringify({
          version: 1,
          segments: [
            { text: 'a', start: 0, end: 1, words: [{ text: 'a', start: 0, end: 1, uncertain: 'yes' }] }
          ]
        })
      )
    ).toThrow('invalid transcript json')
  })

  it('保留段级 speaker（1 起整数；非法值拒绝）', () => {
    const ok = parseJson(
      JSON.stringify({
        version: 1,
        segments: [
          { text: 'a', start: 0, end: 1, words: [], speaker: 1 },
          { text: 'b', start: 1, end: 2, words: [] }
        ]
      })
    )
    expect(ok.segments[0]!.speaker).toBe(1)
    expect('speaker' in ok.segments[1]!).toBe(false)
    for (const speaker of [0, -1, 1.5, '1', null]) {
      expect(() =>
        parseJson(
          JSON.stringify({
            version: 1,
            segments: [{ text: 'a', start: 0, end: 1, words: [], speaker }]
          })
        )
      ).toThrow('invalid transcript json')
    }
  })
})

describe('interpolateWords', () => {
  it('按字符比例生成词并把边界对齐 segment', () => {
    const doc = interpolateWords(parseSrt(SRT))
    const seg = doc.segments[0]!
    expect(seg.words.map((w) => w.text).join(' ')).toContain('Hello')
    expect(seg.words[0]!.start).toBe(1)
    expect(seg.words.at(-1)!.end).toBe(3.5)
    for (let i = 1; i < seg.words.length; i++) {
      expect(seg.words[i]!.start).toBeGreaterThanOrEqual(seg.words[i - 1]!.end - 1e-9)
    }
  })
})

describe('findWordIndex', () => {
  it('二分命中与边界钳制', () => {
    const doc = interpolateWords(parseSrt(SRT))
    const words = flattenWords(doc)
    expect(findWordIndex(words, -5)).toBe(0)
    expect(findWordIndex(words, 999)).toBe(words.length - 1)
    const mid = words[1]!
    expect(findWordIndex(words, (mid.start + mid.end) / 2)).toBe(1)
  })
})

describe('blank line with spaces', () => {
  it('空白分隔行不合并 cue', () => {
    const doc = parseSrt('1\n00:00:01,000 --> 00:00:02,000\nHello\n \n2\n00:00:03,000 --> 00:00:04,000\nWorld\n')
    expect(doc.segments).toHaveLength(2)
    expect(doc.segments[0]!.text).toBe('Hello')
    expect(doc.segments[1]!.text).toBe('World')
  })
})
