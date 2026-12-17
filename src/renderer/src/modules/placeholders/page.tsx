import { useTranslation } from 'react-i18next'
import { Sparkle } from '@phosphor-icons/react'

export function UnderConstructionPage(): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-1">
        <Sparkle size={26} className="text-accent" />
      </div>
      <h2 className="text-lg font-semibold">{t('common.comingSoon')}</h2>
      <p className="max-w-sm text-sm text-secondary">{t('common.comingSoonHint')}</p>
    </div>
  )
}
