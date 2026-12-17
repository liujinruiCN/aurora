import { describe, expect, it } from 'vitest'
import { accumulate } from '../src/renderer/src/lib/teleprompter/use-practice'

describe('accumulate', () => {
  it('按倍速加权累加并封顶时长', () => {
    expect(accumulate(0, 100, 1.5, 10000)).toBe(150)
    expect(accumulate(9950, 100, 1, 10000)).toBe(10000)
  })

  it('未知时长（<=0）不封顶，仍按倍速累加', () => {
    expect(accumulate(500, 100, 2, 0)).toBe(700)
  })
})
