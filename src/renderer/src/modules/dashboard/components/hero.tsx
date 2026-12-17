import { useTranslation } from 'react-i18next'
import { greetingKeyForHour } from '../../../lib/time'

export function Hero(): React.JSX.Element {
  const { t } = useTranslation()
  const hour = new Date().getHours()
  return (
    <div data-testid="dash-greeting">
      <h2 className="text-2xl font-bold tracking-tight">
        {t(greetingKeyForHour(hour))}
        <span className="ml-2 bg-[image:var(--accent-gradient)] bg-clip-text text-transparent">Aurora</span>
      </h2>
      <p className="mt-1 text-sm text-secondary">{t('dashboard.subtitle')}</p>
    </div>
  )
}
