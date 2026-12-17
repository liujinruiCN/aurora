import { describe, expect, it } from 'vitest'
import { nextStarEvents } from '../src/renderer/src/components/star-jar/star-feed'

/**
 * Plan 4 T5 可测星流：`nextStarEvents(prev, next, cap)` 是纯函数。
 * - 增量 > 0 → spawn = min(delta, cap)（单帧最多补 cap 颗，防止一次灌入过多实例）
 * - milestonesReached = (prev, next] 区间内跨过的 10 的倍数（升序）
 * - 增量 ≤ 0 → spawn 0、无里程碑（点数回退/不变不动画）
 */
describe('nextStarEvents', () => {
  it('零增量：不生成星，也无里程碑', () => {
    expect(nextStarEvents(0, 0)).toEqual({ spawn: 0, milestonesReached: [] })
    expect(nextStarEvents(45, 45)).toEqual({ spawn: 0, milestonesReached: [] })
  })

  it('普通增量：spawn = delta，无跨里程碑', () => {
    expect(nextStarEvents(3, 5)).toEqual({ spawn: 2, milestonesReached: [] })
    expect(nextStarEvents(45, 48)).toEqual({ spawn: 3, milestonesReached: [] })
  })

  it('跨过 10 的倍数：里程碑按升序全部列出', () => {
    expect(nextStarEvents(8, 12)).toEqual({ spawn: 4, milestonesReached: [10] })
    expect(nextStarEvents(9, 31)).toEqual({ spawn: 22, milestonesReached: [10, 20, 30] })
    expect(nextStarEvents(10, 20)).toEqual({ spawn: 10, milestonesReached: [20] })
  })

  it('恰好在里程碑上：不重复计入已到达的里程碑', () => {
    expect(nextStarEvents(0, 10)).toEqual({ spawn: 10, milestonesReached: [10] })
    expect(nextStarEvents(10, 10)).toEqual({ spawn: 0, milestonesReached: [] })
    expect(nextStarEvents(10, 11)).toEqual({ spawn: 1, milestonesReached: [] })
  })

  it('cap 限制 spawn 上限，但不裁剪里程碑', () => {
    expect(nextStarEvents(0, 250)).toEqual({ spawn: 200, milestonesReached: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 240, 250] })
    expect(nextStarEvents(195, 260, 200)).toEqual({
      spawn: 65,
      milestonesReached: [200, 210, 220, 230, 240, 250, 260]
    })
    expect(nextStarEvents(0, 30, 7)).toEqual({
      spawn: 7,
      milestonesReached: [10, 20, 30]
    })
  })

  it('自定义 cap：传 0 或负数时 spawn 为 0', () => {
    expect(nextStarEvents(0, 5, 0)).toEqual({ spawn: 0, milestonesReached: [] })
    expect(nextStarEvents(0, 5, -3)).toEqual({ spawn: 0, milestonesReached: [] })
  })

  it('点数回退（重置/删数据）：不生成星', () => {
    expect(nextStarEvents(45, 10)).toEqual({ spawn: 0, milestonesReached: [] })
    expect(nextStarEvents(45, 0)).toEqual({ spawn: 0, milestonesReached: [] })
  })
})
