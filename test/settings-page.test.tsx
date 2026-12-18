// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { DEFAULT_SETTINGS, type Language, type ThemePref } from '../src/shared/settings'
import type {
  AppPaths,
  CacheClearResult,
  CacheStat,
  MigrateResult,
  StorageKind
} from '../src/shared/ipc'
import type { ModelStatus } from '../src/shared/models'
import { useAppStore } from '../src/renderer/src/state/app'
import { useToastStore } from '../src/renderer/src/state/toast'
import SettingsPage from '../src/renderer/src/modules/settings/page'

const PATHS: AppPaths = {
  modelsDir: 'D:/aurora/models',
  exportsDir: 'D:/aurora/exports',
  userDataDir: 'D:/aurora/userData'
}

function modelStatus(over: Partial<ModelStatus> & { id: ModelStatus['id'] }): ModelStatus {
  return {
    kind: over.id === 'whisper-base' ? 'whisper' : 'tts',
    fileName: `${over.id}.bin`,
    path: `D:/aurora/models/${over.id}.bin`,
    present: false,
    sizeBytes: null,
    mtimeMs: null,
    ...over
  }
}

/** 设置页消费的 Aurora API 子集（含模型管理器最小桩） */
function stubAurora() {
  const aurora = {
    app: {
      paths: vi.fn(async () => ({ ...PATHS })),
      openDir: vi.fn(async () => undefined),
      // Rider X3：userData 迁移成功后设置页立即调用 app:relaunch 自动重启
      relaunch: vi.fn(async () => undefined)
    },
    settings: {
      migrate: vi.fn(
        async (kind: StorageKind): Promise<MigrateResult> => ({
          canceled: false,
          needRestart: true,
          target: `D:/aurora/migrated-${kind}`,
          copiedFiles: 2
        })
      )
    },
    cache: {
      stat: vi.fn(
        async (): Promise<CacheStat> => ({
          ttsBytes: 2 * 1024 ** 2,
          recognitionBytes: 1024 ** 2,
          totalBytes: 3 * 1024 ** 2
        })
      ),
      clear: vi.fn(async (): Promise<CacheClearResult> => ({ freedBytes: 3 * 1024 ** 2 }))
    },
    models: {
      list: vi.fn(async () => [
        modelStatus({ id: 'whisper-base', present: true, sizeBytes: 147951465, mtimeMs: 1 }),
        modelStatus({ id: 'tts-melo', fileName: 'model.onnx', path: 'D:/aurora/models/tts-zh' })
      ]),
      download: vi.fn(async () => undefined),
      import: vi.fn(async () => null),
      remove: vi.fn(async () => undefined),
      onProgress: vi.fn(() => () => undefined)
    }
  }
  ;(window as unknown as { aurora: unknown }).aurora = aurora
  return aurora
}

const setTheme = vi.fn<(theme: ThemePref) => Promise<void>>(async () => undefined)
const setLanguage = vi.fn<(language: Language) => Promise<void>>(async () => undefined)

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  setTheme.mockClear()
  setLanguage.mockClear()
  useToastStore.setState({ message: null })
  stubAurora()
  document.documentElement.dataset.theme = 'dark'
  useAppStore.setState({
    settings: structuredClone(DEFAULT_SETTINGS),
    hydrated: true,
    setTheme,
    setLanguage
  })
})

describe('SettingsPage', () => {
  it('渲染外观/存储/模型管理三张卡片（模型列表随卡片加载）', async () => {
    render(<SettingsPage />)
    expect(screen.getByTestId('settings-page')).toBeInTheDocument()
    expect(screen.getByTestId('settings-appearance')).toBeInTheDocument()
    expect(screen.getByTestId('settings-storage')).toBeInTheDocument()
    expect(screen.getByTestId('settings-models')).toBeInTheDocument()
    await screen.findByTestId('model-row-whisper-base')
    expect(screen.getByTestId('model-status-whisper-base')).toHaveTextContent('已安装')
    expect(screen.getByTestId('model-status-tts-melo')).toHaveTextContent('未安装')
  })

  it('主题三选调用 store.setTheme，当前主题高亮', async () => {
    render(<SettingsPage />)
    expect(screen.getByTestId('settings-theme-dark')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('settings-theme-light')).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByTestId('settings-theme-light'))
    expect(setTheme).toHaveBeenCalledWith('light')
    fireEvent.click(screen.getByTestId('settings-theme-system'))
    expect(setTheme).toHaveBeenCalledWith('system')
  })

  it('语言下拉调用 store.setLanguage 并回显当前语言', async () => {
    render(<SettingsPage />)
    const select = screen.getByTestId('settings-language') as HTMLSelectElement
    expect(select.value).toBe('zh-CN')
    fireEvent.change(select, { target: { value: 'en-US' } })
    expect(setLanguage).toHaveBeenCalledWith('en-US')
  })

  it('存储卡显示模型目录并可打开', async () => {
    const aurora = stubAurora()
    render(<SettingsPage />)
    await waitFor(() =>
      expect(screen.getByTestId('settings-models-dir')).toHaveTextContent(PATHS.modelsDir)
    )
    fireEvent.click(screen.getByTestId('settings-open-models-dir'))
    expect(aurora.app.openDir).toHaveBeenCalledWith(PATHS.modelsDir)
  })

  it('迁移按钮两步确认后才调用 settings.migrate，并 toast 重启提示（模型/导出不自动重启）', async () => {
    const aurora = stubAurora()
    render(<SettingsPage />)
    fireEvent.click(screen.getByTestId('migrate-models'))

    // 第一步只展开确认文案，不触发迁移
    expect(screen.getByTestId('migrate-confirm-row-models')).toHaveTextContent(
      '将复制现有文件到新目录，重启后生效'
    )
    expect(aurora.settings.migrate).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('migrate-apply-models'))
    expect(aurora.settings.migrate).toHaveBeenCalledWith('models')
    await waitFor(() =>
      expect(useToastStore.getState().message).toBe('已迁移：D:/aurora/migrated-models，重启后生效')
    )
    // 单目录迁移不自动重启（仅 userData 整树迁移消除漂移窗口）
    expect(aurora.app.relaunch).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(screen.queryByTestId('migrate-confirm-row-models')).not.toBeInTheDocument()
    )
  })

  it('取消确认不发请求且收起确认态', () => {
    const aurora = stubAurora()
    render(<SettingsPage />)
    fireEvent.click(screen.getByTestId('migrate-exports'))
    fireEvent.click(screen.getByTestId('migrate-cancel-exports'))

    expect(aurora.settings.migrate).not.toHaveBeenCalled()
    expect(screen.queryByTestId('migrate-confirm-row-exports')).not.toBeInTheDocument()
  })

  it('用户数据目录行 migrate-data 两步确认后迁移整个 userData，toast 后立即自动重启', async () => {
    const aurora = stubAurora()
    render(<SettingsPage />)
    fireEvent.click(screen.getByTestId('migrate-data'))

    // 第一步只展开整树迁移确认文案（强调注册表记录/停识别/重启/自动清理旧位置），不触发迁移
    expect(screen.getByTestId('migrate-confirm-row-data')).toHaveTextContent(
      '将迁移全部数据（设置/模型/记录/导出/缓存）到新位置，之后自动清理旧位置；仅会在注册表保留一个位置记录。完成后需重启，请先停止识别与播放。'
    )
    expect(aurora.settings.migrate).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('migrate-apply-data'))
    expect(aurora.settings.migrate).toHaveBeenCalledWith('userData')
    await waitFor(() =>
      expect(useToastStore.getState().message).toBe(
        '已迁移到 D:/aurora/migrated-userData，重启后生效并将清理旧数据。'
      )
    )
    // Rider X3：迁移成功 toast 后立即调用 app:relaunch（旧位置的漂移窗口归零）
    await waitFor(() => expect(aurora.app.relaunch).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.queryByTestId('migrate-confirm-row-data')).not.toBeInTheDocument()
    )
  })

  it('userData 迁移成功但自动重启调用失败 → 回退既有「重启后生效」手动提示', async () => {
    const aurora = stubAurora()
    aurora.app.relaunch.mockRejectedValueOnce(new Error('relaunch unavailable'))
    render(<SettingsPage />)

    fireEvent.click(screen.getByTestId('migrate-data'))
    fireEvent.click(screen.getByTestId('migrate-apply-data'))

    await waitFor(() => expect(aurora.app.relaunch).toHaveBeenCalledTimes(1))
    // 迁移结果保留：toast 回退为手动重启提示（既有文案）
    await waitFor(() => expect(useToastStore.getState().message).toBe('重启后生效'))
    await waitFor(() =>
      expect(screen.queryByTestId('migrate-confirm-row-data')).not.toBeInTheDocument()
    )
  })

  it('用户数据行展示当前 userData 根（迁移单元）并标注 aurora/ 子目录说明', async () => {
    render(<SettingsPage />)
    await waitFor(() =>
      expect(screen.getByTestId('settings-user-data-dir')).toHaveTextContent(PATHS.userDataDir)
    )
    expect(screen.getByTestId('settings-user-data-note')).toHaveTextContent(
      '数据位于其下的 aurora/ 子目录'
    )
  })

  it('对话框取消不提示；迁移失败 toast 错误信息', async () => {
    const aurora = stubAurora()
    aurora.settings.migrate.mockResolvedValueOnce({ canceled: true })
    render(<SettingsPage />)

    fireEvent.click(screen.getByTestId('migrate-models'))
    fireEvent.click(screen.getByTestId('migrate-apply-models'))
    await waitFor(() => expect(aurora.settings.migrate).toHaveBeenCalledTimes(1))
    expect(useToastStore.getState().message).toBeNull()

    aurora.settings.migrate.mockRejectedValueOnce(new Error('target directory must be empty'))
    fireEvent.click(screen.getByTestId('migrate-exports'))
    fireEvent.click(screen.getByTestId('migrate-apply-exports'))
    await waitFor(() =>
      expect(useToastStore.getState().message).toBe(
        '迁移失败：target directory must be empty'
      )
    )
    await waitFor(() =>
      expect(screen.queryByTestId('migrate-confirm-row-exports')).not.toBeInTheDocument()
    )
  })

  it('缓存行挂载即显示体积，两步确认后清除并 toast 释放量、刷新统计', async () => {
    const aurora = stubAurora()
    render(<SettingsPage />)

    await waitFor(() =>
      expect(screen.getByTestId('settings-cache-size')).toHaveTextContent('3.0 MB')
    )
    expect(screen.getByTestId('cache-clear')).toHaveTextContent('清除缓存')

    // 第一步只展开确认文案（T9 rider：说明 TTS 临时语音移除与断链影响），不触发清理
    fireEvent.click(screen.getByTestId('cache-clear'))
    expect(screen.getByTestId('cache-confirm-row')).toHaveTextContent(
      '将删除 TTS 与识别临时缓存（不影响模型与导出）'
    )
    expect(screen.getByTestId('cache-confirm-row')).toHaveTextContent(
      '将移除 TTS 临时语音文件（相关识别记录的音频源会显示断链，文稿与积分不受影响）'
    )
    expect(aurora.cache.clear).not.toHaveBeenCalled()

    // 清理后统计归零（第二次 stat 返回空缓存）
    aurora.cache.stat.mockResolvedValueOnce({ ttsBytes: 0, recognitionBytes: 0, totalBytes: 0 })
    fireEvent.click(screen.getByTestId('cache-clear-apply'))
    expect(aurora.cache.clear).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(useToastStore.getState().message).toBe('已释放 3.0 MB'))
    await waitFor(() =>
      expect(screen.getByTestId('settings-cache-size')).toHaveTextContent('0.0 MB')
    )
    expect(aurora.cache.stat).toHaveBeenCalledTimes(2)
    await waitFor(() =>
      expect(screen.queryByTestId('cache-confirm-row')).not.toBeInTheDocument()
    )
  })

  it('取消缓存清除不发请求且收起确认态', () => {
    const aurora = stubAurora()
    render(<SettingsPage />)

    fireEvent.click(screen.getByTestId('cache-clear'))
    fireEvent.click(screen.getByTestId('cache-clear-cancel'))
    expect(aurora.cache.clear).not.toHaveBeenCalled()
    expect(screen.queryByTestId('cache-confirm-row')).not.toBeInTheDocument()
  })

  it('清除失败 toast 错误信息并保留统计', async () => {
    const aurora = stubAurora()
    aurora.cache.clear.mockRejectedValueOnce(new Error('EPERM: operation not permitted'))
    render(<SettingsPage />)

    await waitFor(() =>
      expect(screen.getByTestId('settings-cache-size')).toHaveTextContent('3.0 MB')
    )
    fireEvent.click(screen.getByTestId('cache-clear'))
    fireEvent.click(screen.getByTestId('cache-clear-apply'))
    await waitFor(() =>
      expect(useToastStore.getState().message).toBe(
        '清除缓存失败：EPERM: operation not permitted'
      )
    )
    expect(screen.getByTestId('settings-cache-size')).toHaveTextContent('3.0 MB')
    await waitFor(() =>
      expect(screen.queryByTestId('cache-confirm-row')).not.toBeInTheDocument()
    )
  })
})
