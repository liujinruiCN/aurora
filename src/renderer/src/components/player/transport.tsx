import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CaretDoubleLeft,
  CaretDoubleRight,
  Pause,
  Play,
  SpeakerHigh
} from '@phosphor-icons/react'
import { formatTime } from '../../lib/playback/format'
import { Button } from '../ui/button'

/** 倍速选项（与 PlaybackClock 的 [0.5, 2] clamp 一致）。 */
export const RATE_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const

export interface TransportProps {
  playing: boolean
  duration: number
  getPosition: () => number
  onToggle: () => void
  onSeekBy: (deltaSec: number) => void
  onRate: (rate: number) => void
  rate: number
  onVolume: (volume: number) => void
  volume: number
}

function timeLabelOf(position: number, duration: number): string {
  return `${formatTime(position)} / ${formatTime(duration)}`
}

export function Transport({
  playing,
  duration,
  getPosition,
  onToggle,
  onSeekBy,
  onRate,
  rate,
  onVolume,
  volume
}: TransportProps): React.JSX.Element {
  const { t } = useTranslation()
  const [label, setLabel] = useState(() => timeLabelOf(getPosition(), duration))
  const lastLabel = useRef(label)
  const getPositionRef = useRef(getPosition)
  getPositionRef.current = getPosition

  // 时间显示跟随播放：rAF 轮询 getPosition，仅在显示串变化时刷新；卸载时取消。
  useEffect(() => {
    let raf = 0
    const tick = (): void => {
      const next = timeLabelOf(getPositionRef.current(), duration)
      if (next !== lastLabel.current) {
        lastLabel.current = next
        setLabel(next)
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [duration])

  return (
    <div className="flex items-center gap-1.5" data-testid="transport">
      <Button
        data-testid="tp-back5"
        variant="ghost"
        size="sm"
        className="w-8 px-0"
        aria-label={t('player.back5')}
        title={t('player.back5')}
        onClick={() => onSeekBy(-5)}
      >
        <CaretDoubleLeft size={16} />
      </Button>
      <Button
        data-testid="tp-toggle"
        variant="primary"
        size="sm"
        className="w-9 px-0"
        aria-label={playing ? t('player.pause') : t('player.play')}
        title={playing ? t('player.pause') : t('player.play')}
        onClick={onToggle}
      >
        {playing ? <Pause size={16} weight="fill" /> : <Play size={16} weight="fill" />}
      </Button>
      <Button
        data-testid="tp-fwd5"
        variant="ghost"
        size="sm"
        className="w-8 px-0"
        aria-label={t('player.forward5')}
        title={t('player.forward5')}
        onClick={() => onSeekBy(5)}
      >
        <CaretDoubleRight size={16} />
      </Button>
      <span
        data-testid="tp-time"
        className="min-w-[92px] px-1 text-center font-mono text-xs tabular-nums text-secondary"
      >
        {label}
      </span>
      <div className="ml-auto flex items-center gap-2">
        <select
          data-testid="tp-rate"
          aria-label={t('player.speed')}
          title={t('player.speed')}
          value={String(rate)}
          onChange={(e) => onRate(Number(e.target.value))}
          className="h-8 rounded-[10px] border border-line bg-surface-2 px-2 text-xs text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          {RATE_OPTIONS.map((r) => (
            <option key={r} value={String(r)}>
              {r}x
            </option>
          ))}
        </select>
        <SpeakerHigh size={16} className="shrink-0 text-secondary" aria-hidden />
        <input
          data-testid="tp-volume"
          aria-label={t('player.volume')}
          title={t('player.volume')}
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => onVolume(Number(e.target.value))}
          className="h-1 w-24 cursor-pointer appearance-none rounded-full bg-line-strong"
          style={{ accentColor: 'var(--accent)' }}
        />
      </div>
    </div>
  )
}
