import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import type { DayActivity } from '@shared/activity'
import type { RecordEntry } from '@shared/library'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { HeatmapFull } from '../../components/charts/heatmap-full'
import { Jar3D } from '../../components/star-jar/jar3d'
import { handoffToTeleprompter } from '../../lib/handoff'
import { toDateKey } from '../../lib/heatmap'
import { usePageVisible } from '../../lib/use-page-visible'
import { cn } from '../../lib/cn'
import { usePlayerStore } from '../../state/player'
import { useStatsStore, useStatsSync } from '../../state/stats'

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * 当前月日历网格（周一开头）：返回按周的日期 key 矩阵，`null` = 不属于本月的占位格。
 * 纯日历运算（new Date(y, m, d)），跨月/跨年安全。
 */
export function buildMonthGrid(month: Date): (string | null)[][] {
  const year = month.getFullYear()
  const monthIndex = month.getMonth()
  const firstWeekday = (new Date(year, monthIndex, 1).getDay() + 6) % 7 // 周一=0
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate()
  const weekCount = Math.ceil((firstWeekday + daysInMonth) / 7)
  const grid: (string | null)[][] = []
  for (let week = 0; week < weekCount; week++) {
    const row: (string | null)[] = []
    for (let day = 0; day < 7; day++) {
      const cell = new Date(year, monthIndex, 1 - firstWeekday + week * 7 + day)
      row.push(cell.getMonth() === monthIndex ? toDateKey(cell) : null)
    }
    grid.push(row)
  }
  return grid
}

interface MonthCalendarProps {
  days: Record<string, DayActivity>
  /** 当前月（任意一天） */
  month: Date
  selected: string
  today: string
  onSelectDay(date: string): void
}

/** 当月迷你月历：日格点数圆点 + 小号点数字样、今日高亮、点击选中（与年热力共用同一个选中日）。 */
function MonthCalendar({
  days,
  month,
  selected,
  today,
  onSelectDay
}: MonthCalendarProps): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const language = i18n.language

  const title = useMemo(
    () => new Intl.DateTimeFormat(language, { year: 'numeric', month: 'long' }).format(month),
    [language, month]
  )
  const weekdays = useMemo(() => {
    const format = new Intl.DateTimeFormat(language, { weekday: 'short' })
    // 2024-01-01 是周一，按周一起算
    return Array.from({ length: 7 }, (_, index) => format.format(new Date(2024, 0, 1 + index)))
  }, [language])
  const grid = useMemo(() => buildMonthGrid(month), [month])

  return (
    <Card data-testid="month-calendar" className="p-4">
      <h3 data-testid="month-calendar-title" className="text-sm font-semibold text-primary">
        {title}
      </h3>
      <div className="mt-3 grid grid-cols-7 gap-1 text-center">
        {weekdays.map((weekday) => (
          <span key={weekday} className="text-[10px] text-faint">
            {weekday}
          </span>
        ))}
        {grid.flatMap((row, rowIndex) =>
          row.map((date, columnIndex) => {
            const key = `${rowIndex}-${columnIndex}`
            if (date === null) return <span key={key} aria-hidden="true" />
            const activity = days[date]
            const points = activity?.points ?? 0
            const isToday = date === today
            const isSelected = date === selected
            const label = `${date} · ${t('calendar.points')} ${points} · ${t('calendar.recognitions')} ${activity?.recognitions ?? 0} · ${t('calendar.practices')} ${activity?.practices ?? 0}`
            return (
              <button
                key={key}
                type="button"
                data-testid={`month-cell-${date}`}
                data-points={points}
                data-today={isToday || undefined}
                aria-pressed={isSelected}
                title={label}
                aria-label={label}
                onClick={() => onSelectDay(date)}
                className={cn(
                  'relative mx-auto flex h-8 w-8 items-center justify-center rounded-[8px] border border-transparent text-[11px] tabular-nums text-secondary outline-none transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent/60',
                  isSelected && 'bg-accent/15 text-accent',
                  isToday && 'border-accent/60 font-semibold text-accent'
                )}
              >
                {Number(date.slice(8))}
                {points > 0 && (
                  <>
                    <span
                      data-testid={`month-points-${date}`}
                      className="pointer-events-none absolute right-0.5 top-0.5 text-[8px] leading-none tabular-nums text-accent/80"
                    >
                      {points}
                    </span>
                    <span
                      data-testid={`month-dot-${date}`}
                      className="absolute bottom-1 h-1 w-1 rounded-full bg-accent"
                    />
                  </>
                )}
              </button>
            )
          })
        )}
      </div>
    </Card>
  )
}

/**
 * 学习日历页（Plan 4 T4/T5）：
 * - 顶部左侧大星罐 3D 主展示（Jar3D，无 WebGL 降级为静态罐 + 真实积分）+ 右侧当月迷你月历；
 * - 年热力图读 `stats.days`（识别+练习五档热色），点格切换选中日；
 * - 下方选中日详情卡：识别/练习计数 + 当日本地日 records 迷你列表
 *   （`library:list` 一次加载后按 createdAt 本地日过滤），行内「进入」复用共享 handoff；
 * - `useStatsSync` 挂载加载 + 60s/回到可见时刷新（全局 stats store）。
 */
export default function CalendarPage(): React.JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  useStatsSync()
  const summary = useStatsStore((state) => state.summary)
  const statsError = useStatsStore((state) => state.error)
  const refreshStats = useStatsStore((state) => state.refresh)
  const pageVisible = usePageVisible()

  const today = toDateKey(new Date())
  const [selected, setSelected] = useState<string>(() => toDateKey(new Date()))
  const [records, setRecords] = useState<RecordEntry[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    window.aurora.library
      .list()
      .then((snapshot) => {
        if (alive) setRecords(snapshot.records)
      })
      .catch(() => {
        // 当日记录属装饰性数据：拉取失败保持空态，不影响统计与热力
      })
    return () => {
      alive = false
    }
  }, [])

  const points = summary?.totals.points ?? 0
  const day = summary?.days[selected]
  const dayRecords = useMemo(
    () =>
      records
        .filter((record) => toDateKey(new Date(record.createdAt)) === selected)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [records, selected]
  )

  const openRecord = async (record: RecordEntry): Promise<void> => {
    if (busyId !== null) return
    setBusyId(record.id)
    setError(null)
    try {
      const doc = await window.aurora.library.getTranscript(record.id)
      if (doc === null) {
        setError(t('records.transcriptMissing'))
        return
      }
      const outcome = await handoffToTeleprompter(record, doc, usePlayerStore.getState())
      if (outcome.opened) navigate('/teleprompter')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div data-testid="calendar-page" className="mx-auto flex max-w-5xl flex-col gap-5">
      <h2 data-testid="calendar-title" className="text-sm font-semibold text-primary">
        {t('calendar.title')}
      </h2>

      {/* 统计拉取失败：页面顶部内联错误行 + 重试（保持热力/星罐其余布局） */}
      {statsError !== null && (
        <div
          data-testid="calendar-stats-error"
          role="alert"
          className="flex items-center gap-2 rounded-[8px] border border-danger/30 bg-danger/10 px-3 py-1.5 text-[11px] text-danger"
        >
          <span className="min-w-0 truncate">{t('common.statsFailed', { error: statsError })}</span>
          <Button
            data-testid="calendar-stats-retry"
            variant="ghost"
            size="sm"
            className="ml-auto shrink-0"
            onClick={() => void refreshStats()}
          >
            {t('common.retry')}
          </Button>
        </div>
      )}

      <div className="grid grid-cols-[1fr_360px] gap-5">
        {/* T5 大星罐主展示：3D 折纸星玻璃罐（无 WebGL 自动降级为静态罐 + 点数） */}
        <Card
          data-testid="jar-slot"
          data-points={points}
          className="relative flex h-80 flex-col items-center justify-center"
        >
          <div className="absolute inset-0 p-3">
            <Jar3D points={points} size="lg" active={pageVisible} />
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-3 flex items-baseline justify-center gap-1.5">
            <span data-testid="jar-points" className="text-2xl font-bold tabular-nums text-primary">
              {points}
            </span>
            <span className="text-[11px] text-faint">{t('calendar.points')}</span>
          </div>
        </Card>

        <MonthCalendar
          days={summary?.days ?? {}}
          month={new Date()}
          selected={selected}
          today={today}
          onSelectDay={setSelected}
        />
      </div>

      <Card data-testid="year-heatmap" className="p-4">
        <HeatmapFull
          days={summary?.days ?? {}}
          selected={selected}
          onSelectDay={setSelected}
        />
      </Card>

      <Card data-testid="day-detail" className="p-4">
        <div className="flex items-center justify-between gap-3">
          <h3 data-testid="day-detail-date" className="text-sm font-semibold tabular-nums text-primary">
            {selected}
          </h3>
          <div className="flex items-center gap-4 text-xs text-secondary">
            <span data-testid="day-detail-recognitions">
              {t('calendar.recognitions')}{' '}
              <b className="tabular-nums text-primary">{day?.recognitions ?? 0}</b>
            </span>
            <span data-testid="day-detail-practices">
              {t('calendar.practices')}{' '}
              <b className="tabular-nums text-primary">{day?.practices ?? 0}</b>
            </span>
          </div>
        </div>

        {error !== null && (
          <p
            data-testid="calendar-error"
            role="alert"
            className="mt-2 rounded-[8px] border border-danger/30 bg-danger/10 px-2 py-1 text-[11px] text-danger"
          >
            {error}
          </p>
        )}

        {dayRecords.length === 0 ? (
          <p data-testid="day-empty" className="mt-6 text-center text-xs text-faint">
            {t('calendar.dayEmpty')}
          </p>
        ) : (
          <ul className="mt-3 flex flex-col gap-1.5">
            {dayRecords.map((record) => (
              <li
                key={record.id}
                data-testid="day-record-row"
                data-record-id={record.id}
                className="flex items-center gap-2 rounded-[8px] border border-line bg-surface-2 px-3 py-2"
              >
                <span
                  data-testid="day-record-title"
                  className="min-w-0 truncate text-xs font-medium text-primary"
                  title={record.title}
                >
                  {record.title}
                </span>
                <span data-testid="day-record-engine" className="shrink-0 text-[11px] text-secondary">
                  {record.engine}
                </span>
                <Button
                  data-testid="day-record-enter"
                  variant="primary"
                  size="sm"
                  className="ml-auto"
                  disabled={busyId !== null}
                  onClick={() => void openRecord(record)}
                >
                  {t('records.enter')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}
