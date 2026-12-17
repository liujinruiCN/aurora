import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import {
  CalendarDots,
  Presentation,
  Toolbox,
  Waveform,
  ArrowRight
} from '@phosphor-icons/react'
import { Card } from '../../../components/ui/card'

const cards = [
  { id: 'teleprompter', route: '/teleprompter', icon: Presentation, descKey: 'dashboard.cardTeleprompter' },
  { id: 'recognize', route: '/recognize', icon: Waveform, descKey: 'dashboard.cardRecognize' },
  { id: 'calendar', route: '/calendar', icon: CalendarDots, descKey: 'dashboard.cardCalendar' },
  { id: 'toolbox', route: '/toolbox', icon: Toolbox, descKey: 'dashboard.cardToolbox' }
] as const

export function ModuleGrid(): React.JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return (
    <div className="grid grid-cols-2 gap-3">
      {cards.map(({ id, route, icon: Icon, descKey }) => (
        <Card
          key={id}
          data-testid={`module-card-${id}`}
          role="button"
          tabIndex={0}
          onClick={() => navigate(route)}
          onKeyDown={(e) => e.key === 'Enter' && navigate(route)}
          className="group cursor-pointer p-4 transition-all duration-200 hover:border-line-strong hover:bg-elevated"
        >
          <div className="flex items-start justify-between">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent transition-colors group-hover:bg-accent/20">
              <Icon size={18} />
            </div>
            <ArrowRight size={14} className="mt-1 text-faint transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-accent" />
          </div>
          <h3 className="mt-3 text-sm font-semibold">{t(`nav.${id}`)}</h3>
          <p className="mt-0.5 line-clamp-1 text-xs text-faint">{t(descKey)}</p>
        </Card>
      ))}
    </div>
  )
}
