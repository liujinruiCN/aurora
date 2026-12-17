export interface HeatCell {
  date: string
  count: number
  level: 0 | 1 | 2 | 3 | 4
}

export function getLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count >= 7) return 4
  if (count >= 4) return 3
  if (count >= 2) return 2
  if (count >= 1) return 1
  return 0
}

/** 本地日 key `YYYY-MM-DD`（日历页/热力图共用的日期格式化单点） */
export function toDateKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function buildHeatmapWeeks(
  end: Date,
  weeks: number,
  counts: Record<string, number> = {}
): HeatCell[][] {
  const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate())
  const dow = (endDay.getDay() + 6) % 7 // 周一=0
  const endMonday = new Date(endDay)
  endMonday.setDate(endDay.getDate() - dow)

  const result: HeatCell[][] = []
  for (let w = weeks - 1; w >= 0; w--) {
    const week: HeatCell[] = []
    for (let d = 0; d < 7; d++) {
      const day = new Date(endMonday)
      day.setDate(endMonday.getDate() - w * 7 + d)
      const date = toDateKey(day)
      const count = counts[date] ?? 0
      week.push({ date, count, level: getLevel(count) })
    }
    result.push(week)
  }
  return result
}
