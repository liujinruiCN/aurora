// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { DEFAULT_SETTINGS, type AppSettings } from '../src/shared/settings'
import { useAppStore } from '../src/renderer/src/state/app'
import {
  Onboarding,
  selectOnboardingVisible
} from '../src/renderer/src/components/onboarding/onboarding'

/** 持久化桩：patch 返回合并后的 settings（与主进程语义一致） */
function stubAurora(patch: (partial: Partial<AppSettings>) => Promise<AppSettings>): void {
  ;(window as unknown as { aurora: unknown }).aurora = { settings: { patch } }
}

const merged = (partial: Partial<AppSettings>): AppSettings => ({
  ...structuredClone(DEFAULT_SETTINGS),
  ...partial
})

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  useAppStore.setState({ settings: structuredClone(DEFAULT_SETTINGS), hydrated: true })
  document.documentElement.dataset.theme = 'dark'
})

describe('Onboarding', () => {
  it('六步状态机：下一步 / 上一步 / 圆点推进，末步换为「开始使用」', () => {
    stubAurora(vi.fn(async (partial) => merged(partial)))
    render(<Onboarding />)

    expect(screen.getByTestId('onboarding')).toBeInTheDocument()
    expect(screen.getByTestId('onb-title')).toHaveTextContent('欢迎来到 Aurora')
    // 第 1 步无「上一步」；6 个圆点，首点高亮
    expect(screen.queryByTestId('onb-back')).not.toBeInTheDocument()
    expect(screen.getAllByTestId(/^onb-dot-/)).toHaveLength(6)
    expect(screen.getByTestId('onb-dot-1')).toHaveAttribute('aria-current', 'step')

    // 下一步 → 第 2 步；上一步回到第 1 步
    fireEvent.click(screen.getByTestId('onb-next'))
    expect(screen.getByTestId('onb-dot-2')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByTestId('onb-title')).toHaveTextContent('识别工作台')
    expect(screen.getByTestId('onb-back')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('onb-back'))
    expect(screen.getByTestId('onb-dot-1')).toHaveAttribute('aria-current', 'step')

    // 连点 5 次 → 第 6 步：「下一步」让位给「开始使用」
    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByTestId('onb-next'))
    expect(screen.getByTestId('onb-dot-6')).toHaveAttribute('aria-current', 'step')
    expect(screen.queryByTestId('onb-next')).not.toBeInTheDocument()
    expect(screen.getByTestId('onb-done')).toHaveTextContent('开始使用')

    // 圆点可跳步：点第 3 点回到第 3 步，末步按钮复原为「下一步」
    fireEvent.click(screen.getByTestId('onb-dot-3'))
    expect(screen.getByTestId('onb-dot-3')).toHaveAttribute('aria-current', 'step')
    expect(screen.getByTestId('onb-next')).toBeInTheDocument()
    expect(screen.queryByTestId('onb-done')).not.toBeInTheDocument()
  })

  it('完成：点「开始使用」只写一次 onboardingDone 并关闭遮罩', async () => {
    const patch = vi.fn(async (partial: Partial<AppSettings>) => merged(partial))
    stubAurora(patch)
    render(<Onboarding />)

    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByTestId('onb-next'))
    fireEvent.click(screen.getByTestId('onb-done'))

    await waitFor(() => expect(screen.queryByTestId('onboarding')).not.toBeInTheDocument())
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith({ onboardingDone: true })
    // 写回 store（无广播的降级路径同样保持一致）
    expect(useAppStore.getState().settings?.onboardingDone).toBe(true)
  })

  it('跳过：任意步骤点「跳过」写入 onboardingDone 并关闭', async () => {
    const patch = vi.fn(async (partial: Partial<AppSettings>) => merged(partial))
    stubAurora(patch)
    render(<Onboarding />)

    fireEvent.click(screen.getByTestId('onb-next'))
    fireEvent.click(screen.getByTestId('onb-skip'))

    await waitFor(() => expect(screen.queryByTestId('onboarding')).not.toBeInTheDocument())
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith({ onboardingDone: true })
  })

  it('写入失败仍关闭（首启不因持久化失败被遮罩卡死）', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    stubAurora(
      vi.fn(async () => {
        throw new Error('disk full')
      })
    )
    render(<Onboarding />)

    fireEvent.click(screen.getByTestId('onb-skip'))

    await waitFor(() => expect(screen.queryByTestId('onboarding')).not.toBeInTheDocument())
    expect(errorSpy).toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it('订阅 store：外部 patch（settings:changed 广播 → applySettings）后遮罩自动卸载', () => {
    stubAurora(vi.fn(async (partial) => merged(partial)))
    function Harness(): React.JSX.Element | null {
      const visible = useAppStore(selectOnboardingVisible)
      return visible ? <Onboarding /> : null
    }
    render(<Harness />)
    expect(screen.getByTestId('onboarding')).toBeInTheDocument()

    act(() => {
      useAppStore.getState().applySettings(merged({ onboardingDone: true }))
    })
    expect(screen.queryByTestId('onboarding')).not.toBeInTheDocument()
  })

  it('selectOnboardingVisible：未 hydrate 不显示，onboardingDone 未设置视为首启', () => {
    expect(selectOnboardingVisible({ hydrated: false, settings: null })).toBe(false)
    expect(selectOnboardingVisible({ hydrated: true, settings: null })).toBe(true)
    expect(selectOnboardingVisible({ hydrated: true, settings: structuredClone(DEFAULT_SETTINGS) })).toBe(
      true
    )
    expect(
      selectOnboardingVisible({ hydrated: true, settings: merged({ onboardingDone: true }) })
    ).toBe(false)
    expect(
      selectOnboardingVisible({ hydrated: true, settings: merged({ onboardingDone: false }) })
    ).toBe(true)
  })
})
