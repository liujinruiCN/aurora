import { useTranslation } from 'react-i18next'
import { MoonStars, SunDim, Translate } from '@phosphor-icons/react'
import { useAppStore } from '../state/app'
import { useLocation } from 'react-router-dom'
import { moduleRegistry } from '../modules/registry'
import { Button } from '../components/ui/button'

export function TopBar(): React.JSX.Element {
  const { t } = useTranslation()
  const { settings, setTheme, setLanguage } = useAppStore()
  const location = useLocation()
  const current = moduleRegistry.find((m) => m.manifest.route === location.pathname)
  const isDark = document.documentElement.dataset.theme !== 'light'

  return (
    <header
      // pr-[150px] keeps controls clear of the native caption buttons (titleBarOverlay) drawn at the top-right
      className="flex h-11 shrink-0 items-center justify-between border-b border-line pl-5 pr-[150px]"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      <h1 className="text-[13px] font-semibold tracking-wide text-primary">
        {current ? t(current.manifest.titleKey) : t('common.appName')}
      </h1>
      <div className="flex items-center gap-1" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        <Button
          variant="ghost"
          size="sm"
          data-testid="lang-toggle"
          onClick={() => void setLanguage(settings?.language === 'zh-CN' ? 'en-US' : 'zh-CN')}
          aria-label={t('common.switchLanguage')}
        >
          <Translate size={16} />
          <span className="text-[11px] font-semibold uppercase">{settings?.language === 'zh-CN' ? '中' : 'EN'}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-testid="theme-toggle"
          onClick={() => void setTheme(isDark ? 'light' : 'dark')}
          aria-label={t('common.switchTheme')}
        >
          {isDark ? <MoonStars size={16} /> : <SunDim size={16} />}
        </Button>
      </div>
    </header>
  )
}
