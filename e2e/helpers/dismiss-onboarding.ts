import { expect, type Page } from '@playwright/test'

/**
 * 关闭首启新手向导（Plan 6 T9 / Ruling U5）：
 * 全新 profile 首窗必有向导（settings.onboardingDone 未设置）。等向导出现后，
 * 在渲染进程直接 `window.aurora.settings.patch({onboardingDone:true})`；
 * 主进程 patch 成功后广播 settings:changed，渲染层 store 同步并卸载遮罩
 * （等同用户点「跳过」/「开始使用」，但不依赖按钮文案/步数）。
 * 所有既有 spec 在首个窗口后、任何断言/点击前调用本助手。
 */
export async function dismissOnboarding(window: Page): Promise<void> {
  // 向导在 hydrate 后挂载：先等它出现，避免「patch 先行、向导随后挂载」导致遮罩残留在断言之上
  await expect(window.getByTestId('onb-skip')).toBeVisible({ timeout: 20_000 })
  // 字符串表达式求值（tsconfig.node 无 DOM lib）；evaluate 会等待返回的 Promise
  await window.evaluate('window.aurora.settings.patch({ onboardingDone: true })')
  await expect(window.getByTestId('onboarding')).toHaveCount(0, { timeout: 20_000 })
}
