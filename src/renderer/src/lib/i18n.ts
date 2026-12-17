import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import type { Language } from '@shared/settings'
import zhCN from '../locales/zh-CN'
import enUS from '../locales/en-US'

export function initI18n(language: Language = 'zh-CN'): typeof i18n {
  if (!i18n.isInitialized) {
    void i18n.use(initReactI18next).init({
      resources: { 'zh-CN': zhCN, 'en-US': enUS },
      lng: language,
      fallbackLng: 'zh-CN',
      interpolation: { escapeValue: false }
    })
  } else {
    void i18n.changeLanguage(language)
  }
  return i18n
}
