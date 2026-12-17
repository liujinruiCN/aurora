import { useTranslation } from 'react-i18next'
import { Card } from '../../../components/ui/card'
import { buildHeatmapWeeks, type HeatCell } from '../../../lib/heatmap'
import { cn } from '../../../lib/cn'

const levelClass: Record<HeatCell['level'], string> = {
  0: 'bg-[var(--heat-0)]',
  1: 'bg-[var(--heat-1)]',
  2: 'bg-[var(--heat-2)]',
  3: 'bg-[var(--heat-3)]',
  4: 'bg-[var(--heat-4)]'
}

export function MiniCalendar({ counts }: { counts?: Record<string, number> }): React.JSX.Element {
  const { t } = useTranslation()
  const weeks = buildHeatmapWeeks(new Date(), 12, counts)
  return (
    <Card className="p-4" data-testid="mini-calendar">
      <h3 className="text-sm font-semibold">{t('nav.calendar')}</h3>
      <div className="mt-3 flex gap-1">
        {weeks.map((week, wi) => (
          <div key={wi} className="flex flex-col gap-1">
            {week.map((cell) => (
              <div
                key={cell.date}
                title={`${cell.date} · ${cell.count}`}
                className={cn('h-2.5 w-2.5 rounded-[3px]', levelClass[cell.level])}
              />
            ))}
          </div>
        ))}
      </div>
    </Card>
  )
}
