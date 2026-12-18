import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dismissOnboarding } from './helpers/dismiss-onboarding'

// Ruling O: run against a fresh userData dir so persisted settings never leak in.
function buildEnv(userDataDir: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  // Assign after inheriting process.env so the fresh temp dir always wins.
  env.AURORA_USER_DATA = userDataDir
  return env
}

test('应用启动、主题与语言切换、路由可达', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'aurora-e2e-'))
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({ args: ['out/main/index.js'], env: buildEnv(userDataDir) })
    const window = await app.firstWindow()
    // 首启向导（Plan 6 T9）：先经 settings patch 关闭，后续断言与点击不被遮罩阻挡
    await dismissOnboarding(window)
    await expect(window.getByTestId('dash-greeting')).toBeVisible()
    await expect(window.getByTestId('stat-total')).toBeVisible()

    // 打包构建走 file:// 加载，webRequest 注入 CSP 不生效，必须由构建期 meta 标签兜底
    expect(
      await window.evaluate<boolean>(
        '!!document.querySelector(\'meta[http-equiv="Content-Security-Policy"]\')'
      ),
      'packaged build must ship the CSP meta tag (file:// loads bypass webRequest)'
    ).toBe(true)

    // 用字符串表达式读取 DOM，避免 tsconfig.node 引入 DOM lib
    const currentTheme = (): Promise<string> =>
      window.evaluate<string>('document.documentElement.dataset.theme')

    // 主题切换：默认暗色 → 亮色
    expect(await currentTheme()).toBe('dark')
    await window.getByTestId('theme-toggle').click()
    await expect.poll(currentTheme).toBe('light')

    // 语言切换：中文 → 英文（顶层标题变化）
    await window.getByTestId('lang-toggle').click()
    await expect(window.getByRole('heading', { name: /Good|morning|afternoon|evening|night/i })).toBeVisible()

    // 路由：点击提词器进入真实页面（空态拖放区 + 打开媒体按钮）
    await window.getByTestId('nav-teleprompter').click()
    await expect(window.getByTestId('tp-open-media')).toBeVisible()
  } finally {
    await app?.close()
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
