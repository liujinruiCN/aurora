import { describe, expect, it } from 'vitest'
import {
  reconcileSpawn,
  type SpawnFlight
} from '../src/renderer/src/components/star-jar/star-feed'

/**
 * Plan 5 T7 补星快照结算：点数刷新不得重置在飞补星的起点（否则星星 pop 回罐口/槽位）。
 * `reconcileSpawn(cur, next, inFlight)` 纯函数：
 * - kept：仍在可见范围内的旧在飞补星（startedAt 原样保留，各自时间轴继续推进）；
 * - added：[cur, next) 内的新增实例（从罐口开始下落），与在飞索引去重。
 */
describe('reconcileSpawn', () => {
  it('首次增长：无在飞，全部为新增', () => {
    expect(reconcileSpawn(0, 3, [])).toEqual({ kept: [], added: [0, 1, 2] })
    expect(reconcileSpawn(2, 5, [])).toEqual({ kept: [], added: [2, 3, 4] })
  })

  it('动画未结束再次刷新：旧在飞星保留各自 startedAt，仅新增索引入列', () => {
    const inFlight: SpawnFlight[] = [
      { index: 1, startedAt: 100 },
      { index: 2, startedAt: 100 }
    ]
    const result = reconcileSpawn(3, 5, inFlight)
    expect(result.kept).toEqual(inFlight)
    expect(result.kept[0]).toBe(inFlight[0]) // 原对象保留，不改写 startedAt
    expect(result.added).toEqual([3, 4])
  })

  it('点数回退：超出新数量的旧在飞索引被丢弃，且不新增', () => {
    const result = reconcileSpawn(5, 2, [
      { index: 1, startedAt: 10 },
      { index: 4, startedAt: 20 }
    ])
    expect(result.kept).toEqual([{ index: 1, startedAt: 10 }])
    expect(result.added).toEqual([])
  })

  it('点数不变：保留在飞，无新增', () => {
    const flight = { index: 7, startedAt: 42 }
    expect(reconcileSpawn(8, 8, [flight])).toEqual({ kept: [flight], added: [] })
  })

  it('新增窗口与在飞索引重叠：不重复补星', () => {
    const flight = { index: 2, startedAt: 50 }
    const result = reconcileSpawn(2, 4, [flight])
    expect(result.kept).toEqual([flight])
    expect(result.added).toEqual([3])
  })

  it('入参不被修改', () => {
    const inFlight = [{ index: 0, startedAt: 1 }]
    reconcileSpawn(1, 4, inFlight)
    expect(inFlight).toEqual([{ index: 0, startedAt: 1 }])
  })
})
