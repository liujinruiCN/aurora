import type { ThemePref } from '@shared/settings'

export function resolveTheme(pref: ThemePref, systemPrefersDark: boolean): 'dark' | 'light' {
  if (pref === 'system') return systemPrefersDark ? 'dark' : 'light'
  return pref
}

export function applyTheme(mode: 'dark' | 'light'): void {
  document.documentElement.dataset.theme = mode
  // Plan 6 T2（issue #1）：同步原生标题栏按钮配色。
  // 可选链 + try/catch：jsdom 测试与旧 preload 无 windowApi 时静默跳过；
  // IPC 失败只影响原生按钮，绝不阻塞渲染层主题切换。
  try {
    void window.aurora?.windowApi?.setTheme(mode)
  } catch {
    /* noop */
  }
}

export function systemPrefersDark(): boolean {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true
}
