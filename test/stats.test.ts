import { describe, expect, it, vi } from 'vitest'
import { createStatsService } from '../src/main/services/stats'

/** 本地时刻 → ISO 字符串（经 Date 往返后仍落在同一本地日） */
const iso = (month: number, day: number, hour = 9): string =>
  new Date(2026, month - 1, day, hour, 0).toISOString()

function fakeSources(initial = { records: 1, practices: 1 }) {
  let recordCount = initial.records
  let practiceCount = initial.practices
  const listRecords = vi.fn(async () =>
    Array.from({ length: recordCount }, () => ({ createdAt: iso(12, 17, 9) }))
  )
  const list = vi.fn(async () =>
    Array.from({ length: practiceCount }, () => ({
      startedAt: iso(12, 17, 10),
      completed: true
    }))
  )
  return {
    listRecords,
    list,
    setRecordCount(n: number) {
      recordCount = n
    },
    setPracticeCount(n: number) {
      practiceCount = n
    }
  }
}

describe('stats service', () => {
  it('调用底层各一次并聚合出摘要', async () => {
    const sources = fakeSources()
    const now = () => new Date(2026, 11, 17, 12, 0)
    const svc = createStatsService({ library: sources, practice: sources, now })

    const summary = await svc.summary()

    expect(summary.days['2026-12-17']).toEqual({
      date: '2026-12-17',
      recognitions: 1,
      practices: 1,
      points: 2
    })
    expect(summary.totals).toEqual({ recognitions: 1, practices: 1, points: 2, streakDays: 1 })
    expect(summary.generatedAt).toBe(new Date(2026, 11, 17, 12, 0).getTime())
    expect(sources.listRecords).toHaveBeenCalledTimes(1)
    expect(sources.list).toHaveBeenCalledTimes(1)
  })

  it('2s 内重复调用命中内存缓存，只读一次底层', async () => {
    const sources = fakeSources()
    let t = new Date(2026, 11, 17, 12, 0)
    const svc = createStatsService({ library: sources, practice: sources, now: () => t })

    const first = await svc.summary()
    t = new Date(t.getTime() + 1999)
    const second = await svc.summary()

    expect(second).toEqual(first)
    expect(sources.listRecords).toHaveBeenCalledTimes(1)
    expect(sources.list).toHaveBeenCalledTimes(1)
  })

  it('满 2s 后重新聚合（缓存失效并反映新数据）', async () => {
    const sources = fakeSources()
    let t = new Date(2026, 11, 17, 12, 0)
    const svc = createStatsService({ library: sources, practice: sources, now: () => t })

    const first = await svc.summary()
    expect(first.totals.recognitions).toBe(1)

    sources.setRecordCount(2)
    t = new Date(t.getTime() + 2000)
    const second = await svc.summary()

    expect(second.totals.recognitions).toBe(2)
    expect(second.totals.points).toBe(3)
    expect(second.generatedAt).toBe(t.getTime())
    expect(second.generatedAt).not.toBe(first.generatedAt)
    expect(sources.listRecords).toHaveBeenCalledTimes(2)
    expect(sources.list).toHaveBeenCalledTimes(2)
  })

  it('底层同时支持 ISO 字符串与 epoch 毫秒', async () => {
    const now = () => new Date(2026, 11, 17, 12, 0)
    const svc = createStatsService({
      library: {
        listRecords: async () => [
          { createdAt: new Date(2026, 11, 17, 8, 0).getTime() },
          { createdAt: iso(12, 17, 9) }
        ]
      },
      practice: {
        list: async () => [{ startedAt: new Date(2026, 11, 17, 10, 0).getTime(), completed: false }]
      },
      now
    })

    const summary = await svc.summary()
    expect(summary.days['2026-12-17']).toEqual({
      date: '2026-12-17',
      recognitions: 2,
      practices: 1,
      points: 2
    })
  })
})
