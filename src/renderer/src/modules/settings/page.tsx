import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppPaths, CacheStat, StorageKind } from '@shared/ipc'
import type { Language, ThemePref } from '@shared/settings'
import { ModelManager } from '../../components/model-manager'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { cn } from '../../lib/cn'
import { formatBytes } from '../../lib/format-bytes'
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
  /** 可迁移行（模型/导出目录/用户数据根）：设置页提供「迁移」两步确认 */
  migrateKind?: StorageKind
  /** 迁移相关 testid 前缀（缺省 = kind；用户数据根行用 data，见 Plan 7 T2） */
  migrateTestId?: string
  /** 迁移确认文案 key（数据根行强调停识别/重启/旧目录保留） */
  migrateConfirmKey?: string
}

/**
 * 设置页（Plan 4 T7，替换占位页）三卡：
 * - 外观：主题三选 + 语言下拉，复用全局 useAppStore（与顶栏一致，持久化）；
 * - 存储：`app:paths` 展示模型/导出/用户数据目录，「打开目录」走主进程白名单 openDir；
 *   模型/导出行另有「迁移」（Plan 6 T6）：两步确认后由主进程复制目录并写 settings，重启生效；
 *   用户数据目录行另有「迁移」（Plan 7 R）：整树复制全部数据并记录新位置到注册表，
 *   重启生效且自动清理旧位置（默认目录不留任何文件）；
 * - 模型管理：ModelManager（下载进度事件、导入、删除）。
 */
export default function SettingsPage(): React.JSX.Element {
  const { t } = useTranslation()
  const settings = useAppStore((state) => state.settings)
  const setTheme = useAppStore((state) => state.setTheme)
  const setLanguage = useAppStore((state) => state.setLanguage)
  const [paths, setPaths] = useState<AppPaths | null>(null)
  /** 待确认的迁移行（第一步） */
  const [confirming, setConfirming] = useState<StorageKind | null>(null)
  /** 迁移请求在途（第二步已发出，防重复点击） */
  const [migrating, setMigrating] = useState(false)
  /** 缓存体积快照（挂载与清理后刷新；null = 尚未加载） */
  const [cacheStat, setCacheStat] = useState<CacheStat | null>(null)
  /** 缓存行确认态（两步确认的第一步） */
  const [confirmingCache, setConfirmingCache] = useState(false)
  /** 清理请求在途 */
  const [clearingCache, setClearingCache] = useState(false)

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

  useEffect(() => {
    let alive = true
    window.aurora.cache
      .stat()
      .then((next) => {
        if (alive) setCacheStat(next)
      })
      .catch(() => {
        // 缓存统计失败不阻塞设置页（显示占位符）
      })
    return () => {
      alive = false
    }
  }, [])

  const refreshCacheStat = useCallback(async (): Promise<void> => {
    try {
      setCacheStat(await window.aurora.cache.stat())
    } catch {
      // 刷新失败保留旧值（清理结果本身已成功）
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

  /**
   * 第二步：主进程弹目录框 → 递归复制到空目标 → 写 settings（userData 写注册表位置记录）。
   * 取消（对话框/参数）静默收起；成功 toast 目标路径并提示重启（运行时服务仍用旧目录）。
   * Rider v0.1.3：kind='userData' 成功后立即 `app:relaunch` 自动重启——消除「旧位置
   * 继续写入 → 重启丢失」的漂移窗口；relaunch 调用失败回退既有「重启后生效」手动提示。
   */
  const migrateDir = async (kind: StorageKind): Promise<void> => {
    setMigrating(true)
    try {
      const result = await window.aurora.settings.migrate(kind)
      if (!result.canceled) {
        useToastStore.getState().show(
          t(kind === 'userData' ? 'settings.migratedData' : 'settings.migrated', {
            path: result.target
          })
        )
        if (kind === 'userData') {
          try {
            await window.aurora.app.relaunch()
          } catch {
            // 自动重启失败：保留迁移结果，提示手动重启（既有文案）
            useToastStore.getState().show(t('settings.restartHint'))
          }
        }
      }
    } catch (err) {
      useToastStore.getState().show(t('settings.migrateFailed', { error: errorMessage(err) }))
    } finally {
      setMigrating(false)
      setConfirming(null)
    }
  }

  /**
   * 第二步：清除 TTS 与识别临时缓存（主进程删除并重建两子目录）。
   * 成功 toast 释放量并刷新体积；失败 toast 错误；两种路径都收起确认态。
   */
  const clearCache = async (): Promise<void> => {
    setClearingCache(true)
    try {
      const { freedBytes } = await window.aurora.cache.clear()
      useToastStore.getState().show(t('settings.cacheCleared', { size: formatBytes(freedBytes) }))
      await refreshCacheStat()
    } catch (err) {
      useToastStore.getState().show(t('settings.cacheClearFailed', { error: errorMessage(err) }))
    } finally {
      setClearingCache(false)
      setConfirmingCache(false)
    }
  }

  const pathRows: PathRow[] = [
    {
      key: 'models',
      labelKey: 'settings.modelsDir',
      path: paths?.modelsDir,
      testId: 'settings-models-dir',
      openTestId: 'settings-open-models-dir',
      migrateKind: 'models'
    },
    {
      key: 'exports',
      labelKey: 'settings.exportsDir',
      path: paths?.exportsDir,
      testId: 'settings-exports-dir',
      openTestId: 'settings-open-exports-dir',
      migrateKind: 'exports'
    },
    {
      key: 'userData',
      labelKey: 'settings.userDataDir',
      path: paths?.userDataDir,
      testId: 'settings-user-data-dir',
      openTestId: 'settings-open-user-data-dir',
      // Plan 7 R：整个用户数据目录迁移（整树复制 + 注册表位置记录 + 重启清理旧位置）
      migrateKind: 'userData',
      migrateTestId: 'data',
      migrateConfirmKey: 'settings.migrateDataConfirm'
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
          {pathRows.map((row) => {
            const migrateBase = row.migrateTestId ?? row.migrateKind
            return (
              <li key={row.key} className="flex flex-col gap-1.5">
                <div className="flex items-center gap-3">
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
                  {row.migrateKind !== undefined && row.migrateKind !== confirming && (
                    <Button
                      data-testid={`migrate-${migrateBase}`}
                      size="sm"
                      variant="ghost"
                      title={t('settings.restartHint')}
                      disabled={migrating}
                      onClick={() => setConfirming(row.migrateKind ?? null)}
                    >
                      {t('settings.migrate')}
                    </Button>
                  )}
                </div>
                {row.key === 'userData' && (
                  <p
                    data-testid="settings-user-data-note"
                    className="text-[10px] text-faint"
                  >
                    {t('settings.userDataNote')}
                  </p>
                )}
                {row.migrateKind !== undefined && row.migrateKind === confirming && (
                  <div
                    data-testid={`migrate-confirm-row-${migrateBase}`}
                    className="flex items-center gap-2 rounded-[8px] border border-line bg-surface-2 px-2 py-1.5"
                  >
                    <span className="min-w-0 flex-1 text-[11px] text-secondary">
                      {t(row.migrateConfirmKey ?? 'settings.migrateConfirm')}
                    </span>
                    <Button
                      data-testid={`migrate-apply-${migrateBase}`}
                      variant="primary"
                      size="sm"
                      disabled={migrating}
                      onClick={() => void migrateDir(row.migrateKind as StorageKind)}
                    >
                      {t('settings.migrateConfirmAction')}
                    </Button>
                    <Button
                      data-testid={`migrate-cancel-${migrateBase}`}
                      size="sm"
                      disabled={migrating}
                      onClick={() => setConfirming(null)}
                    >
                      {t('settings.cancelRemove')}
                    </Button>
                  </div>
                )}
              </li>
            )
          })}
          <li className="flex flex-col gap-1.5">
            <div className="flex items-center gap-3">
              <span className="w-24 shrink-0 text-xs text-secondary">{t('settings.cacheLabel')}</span>
              <code
                data-testid="settings-cache-size"
                className="min-w-0 flex-1 truncate rounded-[8px] border border-line bg-surface-2 px-2 py-1 text-[11px] text-primary"
              >
                {cacheStat === null ? '—' : formatBytes(cacheStat.totalBytes)}
              </code>
              {!confirmingCache && (
                <Button
                  data-testid="cache-clear"
                  size="sm"
                  variant="ghost"
                  disabled={clearingCache}
                  onClick={() => setConfirmingCache(true)}
                >
                  {t('settings.cacheClear')}
                </Button>
              )}
            </div>
            {confirmingCache && (
              <div
                data-testid="cache-confirm-row"
                className="flex items-center gap-2 rounded-[8px] border border-line bg-surface-2 px-2 py-1.5"
              >
                <span className="min-w-0 flex-1 text-[11px] text-secondary">
                  {t('settings.cacheConfirm')}
                </span>
                <Button
                  data-testid="cache-clear-apply"
                  variant="primary"
                  size="sm"
                  disabled={clearingCache}
                  onClick={() => void clearCache()}
                >
                  {t('settings.cacheClear')}
                </Button>
                <Button
                  data-testid="cache-clear-cancel"
                  size="sm"
                  disabled={clearingCache}
                  onClick={() => setConfirmingCache(false)}
                >
                  {t('settings.cancelRemove')}
                </Button>
              </div>
            )}
          </li>
        </ul>
      </Card>

      <ModelManager />
    </div>
  )
}
