import { useTranslation } from 'react-i18next'
import { NavLink } from 'react-router-dom'
import { brandIconUrl } from '../assets/brand'
import { moduleIcons } from '../modules/icons'
import { moduleRegistry } from '../modules/registry'
import { Tip } from '../components/ui/tooltip'
import { cn } from '../lib/cn'

export function Sidebar(): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <aside className="flex w-[76px] shrink-0 flex-col items-center gap-1 border-r border-line bg-surface-1/60 py-4 backdrop-blur-xl">
      {/* 品牌图标（Plan 6 T1）：vite 资源 import 取 URL；图内自带圆角暗色瓷砖 */}
      <img
        src={brandIconUrl}
        alt={t('common.appName')}
        data-testid="brand-logo"
        draggable={false}
        className="mb-4 h-7 w-7 rounded-[9px] shadow-[0_6px_20px_rgba(99,102,241,0.35)]"
      />
      {[...moduleRegistry]
        .sort((a, b) => a.manifest.order - b.manifest.order)
        .map(({ manifest }) => {
          const Icon = moduleIcons[manifest.icon]
          return (
            <Tip key={manifest.id} label={t(manifest.titleKey)}>
              <NavLink
                to={manifest.route}
                end={manifest.route === '/'}
                aria-label={t(manifest.titleKey)}
                data-testid={`nav-${manifest.id}`}
                className={({ isActive }) =>
                  cn(
                    'relative flex h-10 w-10 items-center justify-center rounded-xl text-secondary transition-colors duration-150 hover:bg-surface-2 hover:text-primary',
                    isActive && 'bg-surface-2 text-accent'
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && (
                      <span className="absolute -left-[14px] h-5 w-[3px] rounded-full bg-[image:var(--accent-gradient)]" />
                    )}
                    <Icon size={20} weight={isActive ? 'fill' : 'regular'} />
                  </>
                )}
              </NavLink>
            </Tip>
          )
        })}
    </aside>
  )
}
