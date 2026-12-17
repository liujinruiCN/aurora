import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { DayActivity } from '@shared/activity'
import { cn } from '../../lib/cn'
import { buildHeatmapWeeks, type HeatCell } from '../../lib/heatmap'

export interface HeatmapFullProps {
  /** 按本地日 key 的活动明细（`ActivitySummary.days` 原样传入） */
  days: Record<string, DayActivity>
  /** 周列数（默认 53 = 一年视图） */
  weeks?: number
  /** 结束日（默认今天；测试注入固定日期） */
  end?: Date
  /** 当前选中日 `YYYY-MM-DD`；null 表示未选中 */
  selected: string | null
  /** 点击任一日格（回传该日 key） */
  onSelectDay(date: string): void
}

const levelClass: Record<HeatCell['level'], string> = {
  0: 'bg-[var(--heat-0)]',
  1: 'bg-[var(--heat-1)]',
  2: 'bg-[var(--heat-2)]',
  3: 'bg-[var(--heat-3)]',
  4: 'bg-[var(--heat-4)]'
}

/**
 * 年视图热力图（Plan 4 T4）：
 * - `buildHeatmapWeeks(end, 53)` 生成 53 周 × 7 天列网格（周一开头），计数 = 识别 + 练习，
 *   颜色沿用 `getLevel` 五档令牌（--heat-0..4，与仪表盘迷你日历同口径）；
 * - 顶部月份标签行：某周列起点（周一）进入新月份时标注短月名（Intl，随界面语言）；
 * - 每格 title "YYYY-MM-DD · N"，点击回传日期；选中格描环高亮。
 */
export function HeatmapFull({
  days,
  weeks = 53,
  end,
  selected,
  onSelectDay
}: HeatmapFullProps): React.JSX.Element {
  const { i18n } = useTranslation()
  const language = i18n.language

  /** 热力计数 = 当日识别 + 练习（双维度合并） */
  const counts = useMemo(() => {
    const map: Record<string, number> = {}
    for (const day of Object.values(days)) {
      map[day.date] = day.recognitions + day.practices
    }
    return map
  }, [days])

  const endTime = end?.getTime()
  const columns = useMemo(
    () => buildHeatmapWeeks(end ?? new Date(), weeks, counts),
    // end 以时间戳为依赖：调用方每次新建 Date 不触发重算
    [endTime, weeks, counts]
  )

  /** 每月首周（周一进入新月份的第一列）的短月名；其余列为空占位对齐列宽 */
  const monthLabels = useMemo<(string | null)[]>(() => {
    const format = new Intl.DateTimeFormat(language, { month: 'short' })
    const labels: (string | null)[] = []
    let previousMonth: string | null = null
    for (const column of columns) {
      const start = column[0]
      const monthKey = start === undefined ? null : start.date.slice(0, 7)
      if (start !== undefined && monthKey !== previousMonth) {
        labels.push(format.format(new Date(`${start.date}T00:00:00`)))
        previousMonth = monthKey
      } else {
        labels.push(null)
      }
    }
    return labels
  }, [columns, language])

  return (
    <div data-testid="heatmap-full" className="flex flex-col gap-1">
      <div className="flex gap-[3px]" aria-hidden="true">
        {monthLabels.map((label, index) => (
          <div key={index} className="relative h-3.5 w-3 shrink-0">
            {label !== null && (
              <span
                data-testid="heat-month-label"
                className="absolute left-0 top-0 whitespace-nowrap text-[10px] leading-none text-faint"
              >
                {label}
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="flex gap-[3px]">
        {columns.map((column, columnIndex) => (
          <div key={columnIndex} className="flex shrink-0 flex-col gap-[3px]">
            {column.map((cell) => (
              <button
                key={cell.date}
                type="button"
                data-testid={`heat-cell-${cell.date}`}
                title={`${cell.date} · ${cell.count}`}
                aria-pressed={selected === cell.date}
                onClick={() => onSelectDay(cell.date)}
                className={cn(
                  'h-3 w-3 shrink-0 rounded-[3px] outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-accent/60',
                  levelClass[cell.level],
                  selected === cell.date && 'ring-2 ring-accent'
                )}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
