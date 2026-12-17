import { useTranslation } from 'react-i18next'
import { CornersOut } from '@phosphor-icons/react'
import type { DisplayMode } from '../../state/player'
import { usePlayerStore } from '../../state/player'
import { Button } from '../ui/button'
import { cn } from '../../lib/cn'

/** 模式按钮顺序与 i18n key（testid = `mode-${mode}`）。 */
const MODES: Array<{ mode: DisplayMode; labelKey: string }> = [
  { mode: 'karaoke', labelKey: 'player.modeKaraoke' },
  { mode: 'line', labelKey: 'player.modeLine' },
  { mode: 'scroll', labelKey: 'player.modeScroll' }
]

const FONT_SIZE_MIN = 20
const FONT_SIZE_MAX = 72
const SCROLL_SPEED_MIN = 0.5
const SCROLL_SPEED_MAX = 2

/** 显示控制栏（Plan 2 §5.3）：模式切换、字号、滚动速度（仅 scroll）、专注模式。 */
export function DisplayBar(): React.JSX.Element {
  const { t } = useTranslation()
  const displayMode = usePlayerStore((state) => state.displayMode)
  const fontSize = usePlayerStore((state) => state.fontSize)
  const scrollSpeed = usePlayerStore((state) => state.scrollSpeed)
  const focusMode = usePlayerStore((state) => state.focusMode)
  const setDisplayMode = usePlayerStore((state) => state.setDisplayMode)
  const setFontSize = usePlayerStore((state) => state.setFontSize)
  const setScrollSpeed = usePlayerStore((state) => state.setScrollSpeed)
  const setFocusMode = usePlayerStore((state) => state.setFocusMode)

  return (
    <div data-testid="display-bar" className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <div
        role="group"
        className="flex items-center gap-0.5 rounded-[10px] border border-line bg-surface-2 p-0.5"
      >
        {MODES.map(({ mode, labelKey }) => (
          <button
            key={mode}
            type="button"
            data-testid={`mode-${mode}`}
            aria-pressed={displayMode === mode}
            onClick={() => setDisplayMode(mode)}
            className={cn(
              'h-7 rounded-lg px-2.5 text-xs transition-colors',
              displayMode === mode
                ? 'bg-elevated text-primary shadow-sm'
                : 'text-secondary hover:text-primary'
            )}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>

      <label className="flex items-center gap-2 text-xs text-secondary">
        <span className="whitespace-nowrap">{t('player.fontSize')}</span>
        <input
          data-testid="font-size"
          aria-label={t('player.fontSize')}
          type="range"
          min={FONT_SIZE_MIN}
          max={FONT_SIZE_MAX}
          step={1}
          value={fontSize}
          onChange={(e) => setFontSize(Number(e.target.value))}
          className="h-1 w-24 cursor-pointer appearance-none rounded-full bg-line-strong"
          style={{ accentColor: 'var(--accent)' }}
        />
        <span className="w-6 text-right font-mono text-[11px] tabular-nums text-faint">
          {fontSize}
        </span>
      </label>

      {displayMode === 'scroll' && (
        <label className="flex items-center gap-2 text-xs text-secondary">
          <span className="whitespace-nowrap">{t('player.scrollSpeed')}</span>
          <input
            data-testid="scroll-speed"
            aria-label={t('player.scrollSpeed')}
            type="range"
            min={SCROLL_SPEED_MIN}
            max={SCROLL_SPEED_MAX}
            step={0.1}
            value={scrollSpeed}
            onChange={(e) => setScrollSpeed(Number(e.target.value))}
            className="h-1 w-24 cursor-pointer appearance-none rounded-full bg-line-strong"
            style={{ accentColor: 'var(--accent)' }}
          />
          <span className="w-8 text-right font-mono text-[11px] tabular-nums text-faint">
            {scrollSpeed.toFixed(1)}x
          </span>
        </label>
      )}

      <Button
        data-testid="focus-toggle"
        variant={focusMode ? 'primary' : 'ghost'}
        size="sm"
        aria-pressed={focusMode}
        title={`${t('player.focusMode')} (Esc)`}
        onClick={() => setFocusMode(!focusMode)}
        className="ml-auto"
      >
        <CornersOut size={14} weight="bold" />
        {t('player.focusMode')}
      </Button>
    </div>
  )
}
