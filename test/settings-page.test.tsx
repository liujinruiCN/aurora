// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { DEFAULT_SETTINGS, type Language, type ThemePref } from '../src/shared/settings'
import type { AppPaths } from '../src/shared/ipc'
import type { ModelStatus } from '../src/shared/models'
import { useAppStore } from '../src/renderer/src/state/app'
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
      openDir: vi.fn(async () => undefined)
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
})
