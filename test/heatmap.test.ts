import { describe, expect, it } from 'vitest'
import { buildHeatmapWeeks, getLevel } from '../src/renderer/src/lib/heatmap'

describe('getLevel', () => {
  it('按阈值分五档', () => {
    expect(getLevel(0)).toBe(0)
    expect(getLevel(1)).toBe(1)
    expect(getLevel(2)).toBe(2)
    expect(getLevel(3)).toBe(2)
    expect(getLevel(4)).toBe(3)
    expect(getLevel(7)).toBe(4)
    expect(getLevel(99)).toBe(4)
  })
})

describe('buildHeatmapWeeks', () => {
  it('生成指定周数、周一对齐、日期格式 YYYY-MM-DD', () => {
    const weeks = buildHeatmapWeeks(new Date(2026, 11, 17), 4, { '2026-12-17': 5 })
    expect(weeks).toHaveLength(4)
    for (const w of weeks) expect(w).toHaveLength(7)
    const last = weeks[3]!
    const lastDates = last.map((d) => d.date)
    expect(lastDates).toContain('2026-12-17')
    const first = new Date(`${weeks[0]![0]!.date}T00:00:00`)
    expect(first.getDay()).toBe(1)
    const cell = last.find((d) => d.date === '2026-12-17')!
    expect(cell.count).toBe(5)
    expect(cell.level).toBe(3)
  })
})
