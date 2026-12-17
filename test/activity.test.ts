import { describe, expect, it } from 'vitest'
import { aggregateActivity } from '../src/shared/activity'

const at = (month: number, day: number, hour = 9, minute = 0): number =>
  new Date(2026, month - 1, day, hour, minute).getTime()

// 固定「今天」= 2026-12-17 12:00（本地时区），所有用例以它为基准
const NOW = new Date(2026, 11, 17, 12, 0)

describe('aggregateActivity 空输入', () => {
  it('无记录时全零、generatedAt 取 now', () => {
    const summary = aggregateActivity([], [], NOW)
    expect(summary.days).toEqual({})
    expect(summary.totals).toEqual({ recognitions: 0, practices: 0, points: 0, streakDays: 0 })
    expect(summary.generatedAt).toBe(NOW.getTime())
  })
})

describe('aggregateActivity 同日合并', () => {
  it('同一天多条记录与练习合并为单日条目', () => {
    const summary = aggregateActivity(
      [{ createdAt: at(12, 17, 9) }, { createdAt: at(12, 17, 15) }],
      [
        { startedAt: at(12, 17, 10), completed: true },
        { startedAt: at(12, 17, 11), completed: false }
      ],
      NOW
    )
    expect(Object.keys(summary.days)).toEqual(['2026-12-17'])
    expect(summary.days['2026-12-17']).toEqual({
      date: '2026-12-17',
      recognitions: 2,
      practices: 2,
      // points = 识别 2 + 完成练习 1（未完成不加分）
      points: 3
    })
    expect(summary.totals).toEqual({ recognitions: 2, practices: 2, points: 3, streakDays: 1 })
  })
})

describe('aggregateActivity 跨日分布', () => {
  it('不同本地日拆分为独立条目，总量为各日之和', () => {
    const summary = aggregateActivity(
      [{ createdAt: at(12, 12, 8) }, { createdAt: at(12, 16, 20) }],
      [{ startedAt: at(12, 13, 10), completed: true }],
      NOW
    )
    expect(summary.days['2026-12-12']).toEqual({
      date: '2026-12-12',
      recognitions: 1,
      practices: 0,
      points: 1
    })
    expect(summary.days['2026-12-13']).toEqual({
      date: '2026-12-13',
      recognitions: 0,
      practices: 1,
      points: 1
    })
    expect(summary.days['2026-12-16']).toEqual({
      date: '2026-12-16',
      recognitions: 1,
      practices: 0,
      points: 1
    })
    expect(summary.totals.recognitions).toBe(2)
    expect(summary.totals.practices).toBe(1)
    expect(summary.totals.points).toBe(3)
  })

  it('跨午夜按本地日切分（23:59 与次日 00:01 不同 key）', () => {
    const summary = aggregateActivity(
      [{ createdAt: at(12, 16, 23, 59) }, { createdAt: at(12, 17, 0, 1) }],
      [],
      NOW
    )
    expect(Object.keys(summary.days).sort()).toEqual(['2026-12-16', '2026-12-17'])
    expect(summary.days['2026-12-16']?.recognitions).toBe(1)
    expect(summary.days['2026-12-17']?.recognitions).toBe(1)
  })

  it('无效时间戳跳过，不产生 NaN 日期键', () => {
    const summary = aggregateActivity([{ createdAt: Number.NaN }], [], NOW)
    expect(summary.days).toEqual({})
    expect(summary.totals.recognitions).toBe(0)
  })
})

describe('aggregateActivity streak', () => {
  it('今天有点数且连续三天 → streak 3', () => {
    const summary = aggregateActivity(
      [
        { createdAt: at(12, 15) },
        { createdAt: at(12, 16) },
        { createdAt: at(12, 17) }
      ],
      [],
      NOW
    )
    expect(summary.totals.streakDays).toBe(3)
  })

  it('今天无活动但昨天有 → 从昨天回溯（含更早连续日）', () => {
    const summary = aggregateActivity(
      [
        { createdAt: at(12, 14) },
        { createdAt: at(12, 15) },
        { createdAt: at(12, 16) }
      ],
      [],
      NOW
    )
    expect(summary.totals.streakDays).toBe(3)
  })

  it('中断一天后 streak 只计连续段', () => {
    const summary = aggregateActivity(
      [
        { createdAt: at(12, 13) },
        { createdAt: at(12, 16) },
        { createdAt: at(12, 17) }
      ],
      [],
      NOW
    )
    expect(summary.totals.streakDays).toBe(2)
  })

  it('今天与昨天均无活动 → 0', () => {
    const summary = aggregateActivity([{ createdAt: at(12, 15) }], [], NOW)
    expect(summary.totals.streakDays).toBe(0)
  })

  it('今天仅有未完成练习（points=0）时按空处理，从昨天起算', () => {
    const summary = aggregateActivity(
      [],
      [
        { startedAt: at(12, 16), completed: true },
        { startedAt: at(12, 17), completed: false }
      ],
      NOW
    )
    expect(summary.days['2026-12-17']).toEqual({
      date: '2026-12-17',
      recognitions: 0,
      practices: 1,
      points: 0
    })
    expect(summary.totals.streakDays).toBe(1)
  })

  it('仅今天有点数 → streak 1', () => {
    const summary = aggregateActivity([{ createdAt: at(12, 17) }], [], NOW)
    expect(summary.totals.streakDays).toBe(1)
  })
})
