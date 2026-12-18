import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppSettings } from '@shared/settings'
import { brandIconUrl } from '../../assets/brand'
import { cn } from '../../lib/cn'
import { useAppStore } from '../../state/app'
import { Button } from '../ui/button'

/** 向导固定 6 步（Ruling U5）：欢迎 → 识别 → 提词器 → 日历/星罐 → 记录分类 → 设置/模型 */
const STEPS = [1, 2, 3, 4, 5, 6] as const

/**
 * 首启判定（App 订阅此 selector 渲染遮罩）：
 * hydrate 完成且 settings.onboardingDone 未显式 true → 显示。
 * 缺省未设置（undefined）视为首启；store 外部变更（settings:changed 广播 /
 * e2e 直接 patch）会经订阅自动卸载遮罩。
 */
export function selectOnboardingVisible(state: {
  hydrated: boolean
  settings: AppSettings | null
}): boolean {
  return state.hydrated && state.settings?.onboardingDone !== true
}

/**
 * 新手向导（Plan 6 T9 / issue #4）：
 * 全屏磨砂遮罩（z-50，backdrop blur + scrim）内居中卡片（~560px，磨砂 + 品牌描边），
 * 6 步文案 + 步骤圆点（可跳步）+ 上一步/下一步/跳过；末步「开始使用」。
 * 完成或跳过 → settings.patch({onboardingDone:true}) 并写回 store；
 * 写入失败仍关闭（首启不因持久化失败被遮罩卡死）。
 */
export function Onboarding(): React.JSX.Element | null {
  const { t } = useTranslation()
  const [step, setStep] = useState(0)
  /** 本地隐藏标记：patch 失败兜底（成功路径由 App 订阅 store 卸载） */
  const [hidden, setHidden] = useState(false)
  /** 关闭在途：连点/重复触发只写一次 patch */
  const closing = useRef(false)

  const last = step === STEPS.length - 1

  const close = async (): Promise<void> => {
    if (closing.current) return
    closing.current = true
    try {
      const next = await window.aurora.settings.patch({ onboardingDone: true })
      useAppStore.setState({ settings: next })
    } catch (err) {
      console.error('onboarding: failed to persist onboardingDone', err)
    } finally {
      setHidden(true)
    }
  }

  if (hidden) return null

  return (
    <div
      data-testid="onboarding"
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
    >
      {/* 磨砂遮罩：scrim + backdrop blur，覆盖整个窗口（含侧栏/顶栏） */}
      <div className="absolute inset-0 bg-[rgba(6,7,14,0.62)] backdrop-blur-[10px]" aria-hidden />
      <button
        type="button"
        data-testid="onb-skip"
        onClick={() => void close()}
        className="absolute right-6 top-6 rounded-full border border-white/10 bg-surface-2/60 px-3 py-1.5 text-xs text-secondary backdrop-blur transition-colors hover:text-primary"
      >
        {t('onboarding.skip')}
      </button>

      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        className="relative w-full max-w-[560px] rounded-[var(--radius-xl)] border border-line bg-surface-1 p-8 shadow-[var(--shadow-card)] ring-1 ring-accent/35 backdrop-blur-2xl"
      >
        <div className="flex items-center gap-4">
          {/* 品牌图标 + 渐变描边（brand ring） */}
          <div className="shrink-0 rounded-[17px] bg-[image:var(--accent-gradient)] p-[3px] shadow-[0_8px_30px_rgba(99,102,241,0.35)]">
            <img
              src={brandIconUrl}
              alt=""
              draggable={false}
              className="h-12 w-12 rounded-[14px]"
            />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">
              {t('onboarding.stepProgress', { current: step + 1, total: STEPS.length })}
            </p>
            <h2
              id="onboarding-title"
              data-testid="onb-title"
              className="mt-1 text-xl font-semibold text-primary"
            >
              {t(`onboarding.step${step + 1}Title`)}
            </h2>
          </div>
        </div>

        <p
          data-testid="onb-body"
          className="mt-4 min-h-[104px] text-sm leading-7 text-secondary"
        >
          {t(`onboarding.step${step + 1}Body`)}
        </p>

        <div className="mt-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {STEPS.map((n, index) => (
              <button
                key={n}
                type="button"
                data-testid={`onb-dot-${n}`}
                aria-label={t('onboarding.dotLabel', { n })}
                aria-current={index === step ? 'step' : undefined}
                onClick={() => setStep(index)}
                className={cn(
                  'h-2 rounded-full transition-all duration-200',
                  index === step
                    ? 'w-6 bg-[image:var(--accent-gradient)]'
                    : 'w-2 bg-secondary/30 hover:bg-secondary/60'
                )}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            {step > 0 && (
              <Button
                data-testid="onb-back"
                size="sm"
                onClick={() => setStep((current) => Math.max(0, current - 1))}
              >
                {t('onboarding.back')}
              </Button>
            )}
            {!last && (
              <Button
                data-testid="onb-next"
                variant="primary"
                size="sm"
                onClick={() => setStep((current) => Math.min(STEPS.length - 1, current + 1))}
              >
                {t('onboarding.next')}
              </Button>
            )}
            {last && (
              <Button
                data-testid="onb-done"
                variant="primary"
                size="sm"
                onClick={() => void close()}
              >
                {t('onboarding.done')}
              </Button>
            )}
          </div>
        </div>
      </section>
    </div>
  )
}
