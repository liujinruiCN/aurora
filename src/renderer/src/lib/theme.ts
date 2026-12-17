import type { ThemePref } from '@shared/settings'

export function resolveTheme(pref: ThemePref, systemPrefersDark: boolean): 'dark' | 'light' {
  if (pref === 'system') return systemPrefersDark ? 'dark' : 'light'
  return pref
}

export function applyTheme(mode: 'dark' | 'light'): void {
  document.documentElement.dataset.theme = mode
}

export function systemPrefersDark(): boolean {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true
}
