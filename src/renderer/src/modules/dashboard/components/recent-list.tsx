import { useTranslation } from 'react-i18next'
import type { RecordEntry } from '@shared/library'
import { Card } from '../../../components/ui/card'
import { formatCreatedAt } from '../../../state/records'

/** 最近活动（Plan 4 T3）：真实记录前 3 条，标题 + 时间 + 引擎的迷你行。 */
export function RecentList({ items }: { items: RecordEntry[] }): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <Card className="p-4">
      <h3 className="text-sm font-semibold">{t('dashboard.sectionRecent')}</h3>
      {items.length === 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-faint">{t('dashboard.recentEmpty')}</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {items.map((record) => (
            <li key={record.id} data-testid="recent-row" className="flex min-w-0 flex-col gap-0.5">
              <span
                className="truncate text-xs font-medium text-primary"
                title={record.title}
              >
                {record.title}
              </span>
              <span className="flex items-center gap-2 text-[11px] text-faint">
                <span className="font-mono tabular-nums">{formatCreatedAt(record.createdAt)}</span>
                <span className="truncate">{record.engine}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
