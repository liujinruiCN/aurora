import { useTranslation } from 'react-i18next'
import { Card } from '../../../components/ui/card'

export function RecentList({ items }: { items: unknown[] }): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <Card className="p-4">
      <h3 className="text-sm font-semibold">{t('dashboard.sectionRecent')}</h3>
      {items.length === 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-faint">{t('dashboard.recentEmpty')}</p>
      ) : null}
    </Card>
  )
}
