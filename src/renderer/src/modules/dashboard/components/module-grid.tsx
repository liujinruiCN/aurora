import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { ArrowRight } from '@phosphor-icons/react'
import { Card } from '../../../components/ui/card'
import { moduleIcons } from '../../icons'
import { moduleRegistry } from '../../registry'

const cards = moduleRegistry
  .filter((entry) => entry.manifest.descriptionKey !== undefined)
  .sort((a, b) => a.manifest.order - b.manifest.order)

export function ModuleGrid(): React.JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return (
    <div className="grid grid-cols-2 gap-3">
      {cards.map(({ manifest }) => {
        const Icon = moduleIcons[manifest.icon]
        const route = manifest.route
        return (
          <Card
            key={manifest.id}
            data-testid={`module-card-${manifest.id}`}
            role="button"
            tabIndex={0}
            onClick={() => navigate(route)}
            onKeyDown={(e) => {
              if (e.repeat) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                navigate(route)
              }
            }}
            className="group cursor-pointer p-4 transition-all duration-200 hover:border-line-strong hover:bg-elevated"
          >
            <div className="flex items-start justify-between">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent transition-colors group-hover:bg-accent/20">
                <Icon size={18} />
              </div>
              <ArrowRight size={14} className="mt-1 text-faint transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-accent" />
            </div>
            <h3 className="mt-3 text-sm font-semibold">{t(manifest.titleKey)}</h3>
            <p className="mt-0.5 line-clamp-1 text-xs text-faint">{t(manifest.descriptionKey!)}</p>
          </Card>
        )
      })}
    </div>
  )
}
