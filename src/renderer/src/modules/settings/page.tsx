import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppPaths } from '@shared/ipc'
import type { Language, ThemePref } from '@shared/settings'
import { ModelManager } from '../../components/model-manager'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { cn } from '../../lib/cn'
import { useAppStore } from '../../state/app'
import { useToastStore } from '../../state/toast'

const THEMES: readonly ThemePref[] = ['dark', 'light', 'system']
const THEME_KEYS: Record<ThemePref, string> = {
  dark: 'common.themeDark',
  light: 'common.themeLight',
  system: 'common.themeSystem'
}

const LANGUAGES: readonly Language[] = ['zh-CN', 'en-US']
const LANGUAGE_LABELS: Record<Language, string> = {
  'zh-CN': '中文',
  'en-US': 'English'
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

interface PathRow {
  key: string
  labelKey: string
  path: string | undefined
  testId: string
  openTestId: string
}

/**
 * 设置页（Plan 4 T7，替换占位页）三卡：
 * - 外观：主题三选 + 语言下拉，复用全局 useAppStore（与顶栏一致，持久化）；
 * - 存储：`app:paths` 展示模型/导出/用户数据目录，「打开目录」走主进程白名单 openDir；
 * - 模型管理：ModelManager（下载进度事件、导入、删除）。
 */
export default function SettingsPage(): React.JSX.Element {
  const { t } = useTranslation()
  const settings = useAppStore((state) => state.settings)
  const setTheme = useAppStore((state) => state.setTheme)
  const setLanguage = useAppStore((state) => state.setLanguage)
  const [paths, setPaths] = useState<AppPaths | null>(null)

  useEffect(() => {
    let alive = true
    window.aurora.app
      .paths()
      .then((next) => {
        if (alive) setPaths(next)
      })
      .catch(() => {
        // 路径读取失败不阻塞设置页（显示占位符）
      })
    return () => {
      alive = false
    }
  }, [])

  const theme = settings?.theme ?? 'dark'
  const language = settings?.language ?? 'zh-CN'

  const openDir = (path: string | undefined): void => {
    if (path === undefined) return
    window.aurora.app.openDir(path).catch((err: unknown) => {
      useToastStore.getState().show(t('settings.openDirFailed', { error: errorMessage(err) }))
    })
  }

  const pathRows: PathRow[] = [
    {
      key: 'models',
      labelKey: 'settings.modelsDir',
      path: paths?.modelsDir,
      testId: 'settings-models-dir',
      openTestId: 'settings-open-models-dir'
    },
    {
      key: 'exports',
      labelKey: 'settings.exportsDir',
      path: paths?.exportsDir,
      testId: 'settings-exports-dir',
      openTestId: 'settings-open-exports-dir'
    },
    {
      key: 'userData',
      labelKey: 'settings.userDataDir',
      path: paths?.userDataDir,
      testId: 'settings-user-data-dir',
      openTestId: 'settings-open-user-data-dir'
    }
  ]

  return (
    <div data-testid="settings-page" className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <h2 className="text-sm font-semibold text-primary">{t('settings.title')}</h2>

      <Card data-testid="settings-appearance" className="p-4">
        <h3 className="text-sm font-semibold text-primary">{t('settings.appearance')}</h3>
        <p className="mt-1 text-[11px] text-faint">{t('settings.appearanceHint')}</p>
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <span className="w-20 text-xs text-secondary">{t('settings.theme')}</span>
            <div
              role="group"
              aria-label={t('settings.theme')}
              className="inline-flex rounded-[10px] border border-line bg-surface-2 p-0.5"
            >
              {THEMES.map((pref) => (
                <button
                  key={pref}
                  type="button"
                  data-testid={`settings-theme-${pref}`}
                  aria-pressed={theme === pref}
                  onClick={() => void setTheme(pref)}
                  className={cn(
                    'rounded-[8px] px-3 py-1 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/60',
                    theme === pref
                      ? 'bg-elevated font-medium text-primary shadow'
                      : 'text-secondary hover:text-primary'
                  )}
                >
                  {t(THEME_KEYS[pref])}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="w-20 text-xs text-secondary">{t('settings.language')}</span>
            <select
              data-testid="settings-language"
              value={language}
              onChange={(event) => void setLanguage(event.target.value as Language)}
              className="h-8 rounded-[8px] border border-line bg-surface-2 px-2 text-xs text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            >
              {LANGUAGES.map((lng) => (
                <option key={lng} value={lng}>
                  {LANGUAGE_LABELS[lng]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </Card>

      <Card data-testid="settings-storage" className="p-4">
        <h3 className="text-sm font-semibold text-primary">{t('settings.storage')}</h3>
        <ul className="mt-3 flex flex-col gap-2">
          {pathRows.map((row) => (
            <li key={row.key} className="flex items-center gap-3">
              <span className="w-24 shrink-0 text-xs text-secondary">{t(row.labelKey)}</span>
              <code
                data-testid={row.testId}
                className="min-w-0 flex-1 truncate rounded-[8px] border border-line bg-surface-2 px-2 py-1 text-[11px] text-primary"
                title={row.path}
              >
                {row.path ?? '—'}
              </code>
              <Button
                data-testid={row.openTestId}
                size="sm"
                disabled={row.path === undefined}
                onClick={() => openDir(row.path)}
              >
                {t('settings.openDir')}
              </Button>
            </li>
          ))}
        </ul>
      </Card>

      <ModelManager />
    </div>
  )
}
