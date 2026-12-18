export type ThemePref = 'dark' | 'light' | 'system'
export type Language = 'zh-CN' | 'en-US'

export interface AppSettings {
  theme: ThemePref
  language: Language
  storage: {
    modelsDir: string | null
    cacheDir: string | null
    exportsDir: string | null
  }
  /** 首启新手向导已完成（Plan 6 T9）。缺省未设置 → undefined 视为首启；不进 DEFAULT_SETTINGS */
  onboardingDone?: boolean
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  language: 'zh-CN',
  storage: { modelsDir: null, cacheDir: null, exportsDir: null }
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Record<string, unknown> ? DeepPartial<T[K]> : T[K]
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function deepMerge<T>(base: T, patch: DeepPartial<T>): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return patch === undefined ? base : (patch as T)
  }
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue
    const prev = out[k]
    out[k] = isPlainObject(prev) && isPlainObject(v) ? deepMerge(prev, v) : v
  }
  return out as T
}
