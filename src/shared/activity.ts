/**
 * 学习活动聚合纯函数（Plan 4 T1）。
 *
 * 仪表盘/日历/星罐共用同一份 `ActivitySummary`：由识别记录与练习记录**现算**，
 * 不回写任何源文件。日期 key 一律为本地日 `YYYY-MM-DD`。
 *
 * 积分口径（spec §8 裁定）：识别 +1/次、练习完成 +1/次（completed=true）。
 * `practices` 为当日练习次数（含未完成），供「识别+练习」双维度计数展示。
 * streak：从今天（若今天 points>0）或昨天（今天无点数但昨天有）回溯连续有点的天数。
 */

export interface DayActivity {
  date: string
  recognitions: number
  practices: number
  points: number
}

export interface ActivitySummary {
  days: Record<string, DayActivity>
  totals: {
    recognitions: number
    practices: number
    points: number
    streakDays: number
  }
  generatedAt: number
}

/** 本地日 key（与渲染进程 heatmap.ts 的 toIsoDate 同规则；刻意复制避免跨包耦合） */
function toIsoDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** now 偏移 offsetDays 天的本地零点（跨月/年/DST 安全：走本地日历运算而非毫秒相加） */
function localDay(now: Date, offsetDays: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays)
}

export function aggregateActivity(
  records: { createdAt: number }[],
  practices: { startedAt: number; completed: boolean }[],
  now: Date
): ActivitySummary {
  const days: Record<string, DayActivity> = {}
  const totals = { recognitions: 0, practices: 0, points: 0, streakDays: 0 }

  /** 取/建当日条目；无效时间戳（NaN）返回 null 由调用方跳过 */
  function dayFor(time: number): DayActivity | null {
    if (!Number.isFinite(time)) return null
    const date = toIsoDate(new Date(time))
    let entry = days[date]
    if (!entry) {
      entry = { date, recognitions: 0, practices: 0, points: 0 }
      days[date] = entry
    }
    return entry
  }

  for (const record of records) {
    const day = dayFor(record.createdAt)
    if (!day) continue
    day.recognitions += 1
    day.points += 1
    totals.recognitions += 1
    totals.points += 1
  }

  for (const practice of practices) {
    const day = dayFor(practice.startedAt)
    if (!day) continue
    day.practices += 1
    totals.practices += 1
    if (practice.completed) {
      day.points += 1
      totals.points += 1
    }
  }

  // streak：今天有点数则从今天起算；否则昨天有则从昨天起算；都无 → 0
  let cursor: number | null = null
  if ((days[toIsoDate(localDay(now, 0))]?.points ?? 0) > 0) {
    cursor = 0
  } else if ((days[toIsoDate(localDay(now, -1))]?.points ?? 0) > 0) {
    cursor = -1
  }
  if (cursor !== null) {
    while ((days[toIsoDate(localDay(now, cursor))]?.points ?? 0) > 0) {
      totals.streakDays += 1
      cursor -= 1
    }
  }

  return { days, totals, generatedAt: now.getTime() }
}
