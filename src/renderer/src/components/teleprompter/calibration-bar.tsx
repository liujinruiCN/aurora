import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../ui/button'

export interface CalibrationBarProps {
  /** 当前全局偏移（毫秒）。 */
  offsetMs: number
  /** 偏移变化回调；组件本身受控，不持有状态。 */
  onChange(offsetMs: number): void
}

export const OFFSET_MIN = -2000
export const OFFSET_MAX = 2000
export const OFFSET_STEP = 10

function clampOffset(value: number): number {
  return Math.min(Math.max(Math.round(value), OFFSET_MIN), OFFSET_MAX)
}

/**
 * 偏移校准条（Plan 2 §5.4 / T11）：滑条 −2000ms..+2000ms（步进 10ms）+ 数值输入 + 重置。
 * 受控组件：偏移真值在 store，页面接线 `offsetMs={store.offsetMs} onChange={store.setOffset}`。
 * 正值让高亮提前（computeActive 用 t + offset 定位活动词）。
 */
export function CalibrationBar({ offsetMs, onChange }: CalibrationBarProps): React.JSX.Element {
  const { t } = useTranslation()
  // 数字框允许自由编辑（清空/输一半），草稿值随外部 offsetMs 同步；
  // 若当前草稿已等价于新偏移则保留原样，避免打字途中被打断。
  const [draft, setDraft] = useState(String(offsetMs))
  useEffect(() => {
    setDraft((current) => {
      const parsed = Number(current)
      return Number.isFinite(parsed) && parsed === offsetMs ? current : String(offsetMs)
    })
  }, [offsetMs])

  // 数字框只接受有效数字；清空输入（''）不触发回调，避免打字途中的误写。
  const handleNumberInput = (raw: string): void => {
    setDraft(raw)
    if (raw.trim() === '') return
    const value = Number(raw)
    if (!Number.isFinite(value)) return
    onChange(clampOffset(value))
  }

  return (
    <div data-testid="calibration-bar" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <label className="flex items-center gap-2 text-xs text-secondary">
        <span className="whitespace-nowrap">{t('teleprompter.calibrate')}</span>
        <input
          data-testid="cal-range"
          aria-label={t('teleprompter.calibrate')}
          type="range"
          min={OFFSET_MIN}
          max={OFFSET_MAX}
          step={OFFSET_STEP}
          value={offsetMs}
          onChange={(e) => onChange(clampOffset(Number(e.target.value)))}
          className="h-1 w-32 cursor-pointer appearance-none rounded-full bg-line-strong"
          style={{ accentColor: 'var(--accent)' }}
        />
      </label>

      <label className="flex items-center gap-1 text-xs text-secondary">
        <input
          data-testid="cal-input"
          aria-label={`${t('teleprompter.calibrate')} (ms)`}
          type="number"
          min={OFFSET_MIN}
          max={OFFSET_MAX}
          step={OFFSET_STEP}
          value={draft}
          onChange={(e) => handleNumberInput(e.target.value)}
          className="h-7 w-20 rounded-[8px] border border-line bg-surface-2 px-2 text-right font-mono text-xs tabular-nums text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        />
        <span className="text-[11px] text-faint">ms</span>
      </label>

      <Button data-testid="cal-reset" variant="ghost" size="sm" onClick={() => onChange(0)}>
        {t('teleprompter.calReset')}
      </Button>

      <span className="text-[11px] text-faint">{t('teleprompter.offsetHint')}</span>
    </div>
  )
}
