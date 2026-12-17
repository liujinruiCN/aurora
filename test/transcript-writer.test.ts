import { describe, expect, it } from 'vitest'
import { parseSrt } from '../src/shared/transcript/parse-srt'
import { toSrt, toVtt, toJson } from '../src/shared/transcript/writer'

const doc = parseSrt(`1\n00:00:01,000 --> 00:00:03,500\nHello\n`)
describe('writer', () => {
  it('SRT 往返保持时间与文本', () => {
    const back = parseSrt(toSrt(doc))
    expect(back.segments[0]!.start).toBe(1)
    expect(back.segments[0]!.end).toBe(3.5)
    expect(back.segments[0]!.text).toBe('Hello')
  })
  it('VTT 带 WEBVTT 头且小数点为点', () => {
    expect(toVtt(doc).startsWith('WEBVTT')).toBe(true)
    expect(toVtt(doc)).toContain('00:00:01.000 --> 00:00:03.500')
  })
  it('JSON 为合法 version 1 文档', () => {
    expect(JSON.parse(toJson(doc)).version).toBe(1)
  })
})
