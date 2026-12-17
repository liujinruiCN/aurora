import { useTranslation } from 'react-i18next'
import { NavLink } from 'react-router-dom'
import {
  CalendarDots,
  ClockCounterClockwise,
  GearSix,
  House,
  Presentation,
  Toolbox,
  Waveform
} from '@phosphor-icons/react'
import type { IconName } from '../modules/manifest'
import { moduleRegistry } from '../modules/registry'
import { Tip } from '../components/ui/tooltip'
import { cn } from '../lib/cn'

const icons: Record<IconName, typeof House> = {
  house: House,
  presentation: Presentation,
  waveform: Waveform,
  'clock-counter-clockwise': ClockCounterClockwise,
  'calendar-dots': CalendarDots,
  toolbox: Toolbox,
  'gear-six': GearSix
}

export function Sidebar(): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <aside className="flex w-[76px] shrink-0 flex-col items-center gap-1 border-r border-line bg-surface-1/60 py-4 backdrop-blur-xl">
      <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-2xl bg-[image:var(--accent-gradient)] text-[15px] font-bold text-white shadow-[0_6px_20px_rgba(99,102,241,0.45)]">
        A
      </div>
      {[...moduleRegistry]
        .sort((a, b) => a.manifest.order - b.manifest.order)
        .map(({ manifest }) => {
          const Icon = icons[manifest.icon]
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
