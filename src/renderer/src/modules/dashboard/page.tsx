import { useTranslation } from 'react-i18next'
import { Fire, Star, Waveform } from '@phosphor-icons/react'
import { Badge } from '../../components/ui/badge'
import { Hero } from './components/hero'
import { StatCard } from './components/stat-card'
import { ModuleGrid } from './components/module-grid'
import { RecentList } from './components/recent-list'
import { MiniCalendar } from './components/mini-calendar'
import { StarJar } from './components/star-jar'

const snapshot = { total: 0, streak: 0, points: 0, recent: [] as unknown[] }

export default function DashboardPage(): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="mx-auto grid max-w-5xl grid-cols-[1fr_320px] gap-5">
      <div className="flex flex-col gap-5">
        <Hero />
        <div className="grid grid-cols-3 gap-3">
          <StatCard id="stat-total" label={t('dashboard.statTotal')} value={snapshot.total} unit={t('dashboard.statUnitTimes')} icon={<Waveform size={18} />} />
          <StatCard id="stat-streak" label={t('dashboard.statStreak')} value={snapshot.streak} unit={t('dashboard.statUnitDays')} icon={<Fire size={18} />} />
          <StatCard id="stat-points" label={t('dashboard.statPoints')} value={snapshot.points} unit={t('dashboard.statUnitPoints')} icon={<Star size={18} />} />
        </div>
        <section>
          <div className="mb-2 flex items-center gap-2">
            <h3 className="text-sm font-semibold">{t('dashboard.sectionModules')}</h3>
            <Badge tone="accent">v0.1</Badge>
          </div>
          <ModuleGrid />
        </section>
      </div>
      <div className="flex flex-col gap-5">
        <RecentList items={snapshot.recent} />
        <MiniCalendar />
        <StarJar points={snapshot.points} />
      </div>
    </div>
  )
}
