import { describe, expect, it } from 'vitest'
import { greetingKeyForHour } from '../src/renderer/src/lib/time'

describe('greetingKeyForHour', () => {
  it('按小时区间返回问候键', () => {
    expect(greetingKeyForHour(6)).toBe('dashboard.greetingMorning')
    expect(greetingKeyForHour(13)).toBe('dashboard.greetingAfternoon')
    expect(greetingKeyForHour(20)).toBe('dashboard.greetingEvening')
    expect(greetingKeyForHour(2)).toBe('dashboard.greetingNight')
  })
})
