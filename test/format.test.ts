import { describe, expect, it } from 'vitest'
import { formatTime } from '../src/renderer/src/lib/playback/format'

describe('formatTime', () => {
  it('格式化 m:ss 与 h:mm:ss', () => {
    expect(formatTime(0)).toBe('0:00')
    expect(formatTime(65)).toBe('1:05')
    expect(formatTime(3725)).toBe('1:02:05')
    expect(formatTime(Number.NaN)).toBe('0:00')
  })
})
