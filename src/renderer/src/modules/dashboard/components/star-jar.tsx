import { useTranslation } from 'react-i18next'
import { Card } from '../../../components/ui/card'

export function StarJar({ points }: { points: number }): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <Card className="relative overflow-hidden p-4" data-testid="star-jar" data-points={points}>
      <h3 className="text-sm font-semibold">{t('dashboard.sectionStarJar')}</h3>
      <div className="relative mx-auto mt-3 flex h-36 w-28 items-end justify-center rounded-b-[42%] rounded-t-[38%] border border-line-strong bg-gradient-to-b from-white/5 to-accent/10 backdrop-blur-sm">
        <div className="absolute inset-x-2 bottom-2 h-16 rounded-b-[40%] bg-accent/15 blur-md" />
        <div className="absolute bottom-6 flex gap-1">
          {Array.from({ length: Math.min(points, 12) }).map((_, i) => (
            <span
              key={i}
              className="inline-block h-2 w-2 rotate-45 rounded-[2px] bg-[image:var(--accent-gradient)] opacity-80"
            />
          ))}
        </div>
      </div>
      <p className="mt-3 text-center text-[11px] leading-relaxed text-faint">{t('dashboard.starJarHint')}</p>
    </Card>
  )
}
