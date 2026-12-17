import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Fire, Star, Waveform } from '@phosphor-icons/react'
import type { RecordEntry } from '@shared/library'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { useStatsStore, useStatsSync } from '../../state/stats'
import { Hero } from './components/hero'
import { StatCard } from './components/stat-card'
import { ModuleGrid } from './components/module-grid'
import { RecentList } from './components/recent-list'
import { MiniCalendar } from './components/mini-calendar'
import { StarJar } from './components/star-jar'
import { WeekSetCard } from './components/week-set-card'

/** 最近活动条数 */
const RECENT_LIMIT = 3

/**
 * 仪表盘（Plan 4 T3，T5 星罐 3D 化）：
 * - 统计卡/星罐/日历全部读 `activity:summary`（挂载 + 60s + 回到可见时刷新）；
 * - 最近活动取 `library:list` 中 createdAt 倒序前 3 条（装饰性数据，失败保持空态）；
 * - 星罐卡内是 3D 折纸星玻璃罐（small；无 WebGL 自动降级为静态罐 + 真实点数）。
 */
export default function DashboardPage(): React.JSX.Element {
  const { t } = useTranslation()
  useStatsSync()
  const summary = useStatsStore((state) => state.summary)
  const statsError = useStatsStore((state) => state.error)
  const statsLoading = useStatsStore((state) => state.loading)
  const refreshStats = useStatsStore((state) => state.refresh)
  const [recent, setRecent] = useState<RecordEntry[]>([])

  useEffect(() => {
    let alive = true
    window.aurora.library
      .list()
      .then((snapshot) => {
        if (!alive) return
        setRecent(
          [...snapshot.records]
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .slice(0, RECENT_LIMIT)
        )
      })
      .catch(() => {
        // 最近活动是装饰性数据：拉取失败保持空态，不影响统计卡
      })
    return () => {
      alive = false
    }
  }, [])

  const totals = summary?.totals ?? {
    recognitions: 0,
    practices: 0,
    points: 0,
    streakDays: 0
  }
  /** 日历计数 = 当日识别 + 练习（双维度热力） */
  const counts = useMemo(() => {
    const map: Record<string, number> = {}
    if (summary) {
      for (const day of Object.values(summary.days)) {
        map[day.date] = day.recognitions + day.practices
      }
    }
    return map
  }, [summary])

  return (
    <div className="mx-auto grid max-w-5xl grid-cols-[1fr_320px] gap-5">
      <div className="flex flex-col gap-5">
        <Hero />
        {/* 统计拉取失败：内联错误行 + 重试（首次加载仍显示骨架，不阻塞页面其他卡片） */}
        {statsError !== null && (
          <div
            data-testid="dashboard-stats-error"
            role="alert"
            className="flex items-center gap-2 rounded-[8px] border border-danger/30 bg-danger/10 px-3 py-1.5 text-[11px] text-danger"
          >
            <span className="min-w-0 truncate">{t('common.statsFailed', { error: statsError })}</span>
            <Button
              data-testid="dashboard-stats-retry"
              variant="ghost"
              size="sm"
              className="ml-auto shrink-0"
              onClick={() => void refreshStats()}
            >
              {t('common.retry')}
            </Button>
          </div>
        )}
        {statsLoading && summary === null ? (
          <div data-testid="stats-skeleton" aria-hidden className="grid grid-cols-3 gap-3">
            {[0, 1, 2].map((index) => (
              <Card key={index} className="h-[76px] animate-pulse bg-surface-2" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-3">
            <StatCard id="stat-total" label={t('dashboard.statTotal')} value={totals.recognitions} unit={t('dashboard.statUnitTimes')} icon={<Waveform size={18} />} />
            <StatCard id="stat-streak" label={t('dashboard.statStreak')} value={totals.streakDays} unit={t('dashboard.statUnitDays')} icon={<Fire size={18} />} />
            <StatCard id="stat-points" label={t('dashboard.statPoints')} value={totals.points} unit={t('dashboard.statUnitPoints')} icon={<Star size={18} />} />
          </div>
        )}
        <WeekSetCard />
        <section>
          <div className="mb-2 flex items-center gap-2">
            <h3 className="text-sm font-semibold">{t('dashboard.sectionModules')}</h3>
            <Badge tone="accent">v0.1</Badge>
          </div>
          <ModuleGrid />
        </section>
      </div>
      <div className="flex flex-col gap-5">
        <RecentList items={recent} />
        <MiniCalendar counts={counts} />
        <StarJar points={totals.points} />
      </div>
    </div>
  )
}
