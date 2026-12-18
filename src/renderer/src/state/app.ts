import { create } from 'zustand'
import type { AppSettings, Language, ThemePref } from '@shared/settings'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { initI18n } from '../lib/i18n'
import { applyTheme, resolveTheme, systemPrefersDark } from '../lib/theme'

interface AppState {
  settings: AppSettings | null
  hydrated: boolean
  hydrate(): Promise<void>
  /** 应用主进程广播的 settings（settings:changed）：主题/语言生效后写回 store */
  applySettings(next: AppSettings): void
  setTheme(theme: ThemePref): Promise<void>
  setLanguage(language: Language): Promise<void>
}

export const useAppStore = create<AppState>((set, get) => ({
  settings: null,
  hydrated: false,

  async hydrate() {
    try {
      const settings = await window.aurora.settings.get()
      initI18n(settings.language)
      applyTheme(resolveTheme(settings.theme, systemPrefersDark()))
      set({ settings, hydrated: true })
      if (settings.theme === 'system') {
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
          const cur = get().settings
          if (cur?.theme === 'system') applyTheme(e.matches ? 'dark' : 'light')
        })
      }
    } catch (err) {
      console.error('hydrate failed', err)
      initI18n('zh-CN')
      applyTheme('dark')
      set({ settings: structuredClone(DEFAULT_SETTINGS), hydrated: true })
    }
  },

  applySettings(next) {
    initI18n(next.language)
    applyTheme(resolveTheme(next.theme, systemPrefersDark()))
    set({ settings: next })
  },

  async setTheme(theme) {
    const next = await window.aurora.settings.patch({ theme })
    applyTheme(resolveTheme(theme, systemPrefersDark()))
    set({ settings: next })
  },

  async setLanguage(language) {
    const next = await window.aurora.settings.patch({ language })
    await initI18n(language).changeLanguage(language)
    set({ settings: next })
  }
}))
