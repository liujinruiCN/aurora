import { describe, expect, it } from 'vitest'
import { parseSrt } from '../src/shared/transcript/parse-srt'
import type { TranscriptDoc } from '../src/shared/transcript'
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

  it('srt/vtt 在段文本前加说话人前缀（speaker 存在时）', () => {
    const spoken: TranscriptDoc = {
      version: 1,
      segments: [
        { text: '你好', start: 0, end: 1, words: [], speaker: 1 },
        { text: 'Hello', start: 1, end: 2, words: [], speaker: 2 },
        { text: '无标记', start: 2, end: 3, words: [] }
      ]
    }
    const srt = parseSrt(toSrt(spoken))
    expect(srt.segments[0]!.text).toBe('[说话人 1] 你好')
    expect(srt.segments[1]!.text).toBe('[说话人 2] Hello')
    // 无 speaker 的段不加前缀
    expect(srt.segments[2]!.text).toBe('无标记')
    const vtt = toVtt(spoken)
    expect(vtt).toContain('[说话人 1] 你好')
    expect(vtt).toContain('[说话人 2] Hello')
    expect(vtt).not.toContain('[说话人 3]')
  })
})
