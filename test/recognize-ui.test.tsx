// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { initI18n } from '../src/renderer/src/lib/i18n'
import {
  DEFAULT_RECOGNITION_OPTIONS,
  useRecognizeStore
} from '../src/renderer/src/state/recognize'
import RecognizePage from '../src/renderer/src/modules/recognize/page'
import { Dropzone } from '../src/renderer/src/modules/recognize/components/dropzone'
import { ParamsPanel } from '../src/renderer/src/modules/recognize/components/params-panel'

/** 识别页消费的 Aurora API 子集（init → engines/models.list/onEvent；dialog 由点击路径用） */
function stubAurora() {
  const aurora = {
    recognition: {
      start: vi.fn(async () => ({ jobId: 'job-1' })),
      cancel: vi.fn(async () => undefined),
      engines: vi.fn(async () => ({
        engines: [
          { id: 'whisper-base', label: 'Whisper base', available: true },
          { id: 'text', label: 'Text import', available: true },
          { id: 'ocr', label: 'OCR', available: true }
        ],
        diarization: { available: false, reason: 'diarization models missing' }
      })),
      onEvent: vi.fn(() => () => undefined)
    },
    models: {
      list: vi.fn(async () => [
        {
          id: 'whisper-base',
          kind: 'whisper',
          fileName: 'ggml-base.bin',
          path: 'D:/models/ggml-base.bin',
          present: true,
          sizeBytes: 1,
          mtimeMs: 1
        }
      ])
    },
    dialog: { open: vi.fn(async () => []) },
    file: { getPathForFile: vi.fn(() => '') }
  }
  ;(window as unknown as { aurora: unknown }).aurora = aurora
  return aurora
}

function resetStore(): void {
  useRecognizeStore.setState({
    file: null,
    options: { ...DEFAULT_RECOGNITION_OPTIONS },
    engines: [],
    diarization: { available: false },
    diarizeTouched: false,
    job: null,
    result: null,
    error: null,
    toast: null
  })
}

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  stubAurora()
  // jsdom 无 matchMedia：命中「减少动态效果」分支，箭头静态（断言仍以 testid 为准）
  window.matchMedia = vi.fn().mockReturnValue({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  }) as unknown as typeof window.matchMedia
  resetStore()
})

describe('Dropzone', () => {
  it('渲染浮动箭头、格式说明行与提示文案', () => {
    render(<Dropzone />)
    expect(screen.getByTestId('dropzone-arrow')).toBeInTheDocument()
    expect(screen.getByText('拖放音频、视频、图片或文本文件到这里，或点击选择')).toBeInTheDocument()
    expect(screen.getByText(/音频（mp3 wav flac ape m4a…）/)).toBeInTheDocument()
    expect(screen.getByTestId('recognize-open')).toBeInTheDocument()
    // 无文件时不显示 chip
    expect(screen.queryByTestId('file-chip')).not.toBeInTheDocument()
  })

  it('dragOver 放大态：data-drag-over + 强调描边；drop 后复位', () => {
    render(<Dropzone />)
    const card = screen.getByTestId('recognize-dropzone')
    fireEvent.dragOver(card)
    expect(card).toHaveAttribute('data-drag-over', 'true')
    expect(card.className).toContain('border-accent')
    fireEvent.dragLeave(card)
    expect(card).toHaveAttribute('data-drag-over', 'false')
  })

  it('dragleave 仅在指针真正离开卡片时清除 dragOver（子元素间移动不清除）', () => {
    // jsdom 未实现 DragEvent（fireEvent 会退化为 Event 丢弃 init）：用 MouseEvent 垫片
    // 让 relatedTarget 通过原生构造参数进入事件
    const win = window as unknown as { DragEvent?: typeof MouseEvent }
    const original = win.DragEvent
    class DragEventShim extends MouseEvent {}
    win.DragEvent = DragEventShim as unknown as typeof MouseEvent
    try {
      render(<Dropzone />)
      const card = screen.getByTestId('recognize-dropzone')
      fireEvent.dragOver(card)
      expect(card).toHaveAttribute('data-drag-over', 'true')

      // relatedTarget 仍在卡片内：视为内部移动，保持放大态（防闪烁）
      fireEvent.dragLeave(card, { relatedTarget: screen.getByTestId('dropzone-arrow') })
      expect(card).toHaveAttribute('data-drag-over', 'true')

      // relatedTarget 为空：指针离开
      fireEvent.dragLeave(card, { relatedTarget: null })
      expect(card).toHaveAttribute('data-drag-over', 'false')
    } finally {
      win.DragEvent = original
    }
  })

  it('回车只在卡片自身聚焦时触发选择；内部按钮按键不被外层劫持', () => {
    const aurora = stubAurora()
    render(<Dropzone />)
    const card = screen.getByTestId('recognize-dropzone')

    // 卡片自身聚焦 + Enter → 打开选择对话框
    fireEvent.keyDown(card, { key: 'Enter' })
    expect(aurora.dialog.open).toHaveBeenCalledTimes(1)

    // 内部按钮上的 Enter 不冒泡触发卡片选择（按钮自身原生行为保留）
    fireEvent.keyDown(screen.getByTestId('recognize-open'), { key: 'Enter' })
    expect(aurora.dialog.open).toHaveBeenCalledTimes(1)

    // 容器语义：group 而非 button（不再伪装成按钮）
    expect(card).not.toHaveAttribute('role', 'button')
    expect(card).toHaveAttribute('role', 'group')
  })

  it('任务进行中：禁用选择/移除与拖放，显示“识别进行中”', () => {
    act(() => {
      useRecognizeStore.setState({
        file: { path: 'D:/media/sine.wav', name: 'sine.wav', size: 0, kind: 'audio' },
        job: { id: '', phase: 'preprocess', progress: 0 }
      })
    })
    render(<Dropzone />)
    const card = screen.getByTestId('recognize-dropzone')
    expect(card).toHaveAttribute('data-busy', 'true')
    expect(screen.getByTestId('dropzone-running')).toHaveTextContent('识别进行中')
    expect(screen.getByTestId('recognize-open')).toBeDisabled()
    expect(screen.getByTestId('file-clear')).toBeDisabled()

    // 运行中不进入拖放态（drop 处理被锁）
    fireEvent.dragOver(card)
    expect(card).toHaveAttribute('data-drag-over', 'false')
  })

  it('已选文件显示名称+大小 chip，可移除', () => {
    act(() => {
      useRecognizeStore.getState().setFile({
        path: 'D:/media/sine.wav',
        name: 'sine.wav',
        size: 2048,
        kind: 'audio'
      })
    })
    render(<Dropzone />)
    expect(screen.getByTestId('file-chip')).toHaveTextContent('sine.wav')
    expect(screen.getByTestId('file-chip')).toHaveTextContent('2.0 KB')
    fireEvent.click(screen.getByTestId('file-clear'))
    expect(useRecognizeStore.getState().file).toBeNull()
  })
})

describe('ParamsPanel', () => {
  function renderPanel(): void {
    render(
      <MemoryRouter>
        <ParamsPanel />
      </MemoryRouter>
    )
  }

  it('start 按钮需要文件：无文件禁用，选文件后启用；运行中切换为取消按钮', async () => {
    renderPanel()
    const start = screen.getByTestId('start-btn')
    expect(start).toBeDisabled()
    expect(screen.queryByTestId('cancel-btn')).not.toBeInTheDocument()

    act(() => {
      useRecognizeStore.getState().setFile({
        path: 'D:/media/sine.wav',
        name: 'sine.wav',
        size: 0,
        kind: 'audio'
      })
    })
    expect(screen.getByTestId('start-btn')).toBeEnabled()

    fireEvent.click(screen.getByTestId('start-btn'))
    await waitFor(() => expect(screen.getByTestId('cancel-btn')).toBeInTheDocument())
    expect(screen.queryByTestId('start-btn')).not.toBeInTheDocument()
  })

  it('参数控件齐全：引擎/语言/后端单选/6+全部输出/开关默认值/diarize 不可用时禁用提示', () => {
    act(() => {
      useRecognizeStore.setState({
        engines: [
          { id: 'whisper-base', label: 'Whisper base', available: true, modelPresent: true },
          { id: 'text', label: 'Text import', available: true },
          { id: 'ocr', label: 'OCR', available: true }
        ]
      })
    })
    renderPanel()

    expect(screen.getByTestId('engine-select')).toBeInTheDocument()
    expect(screen.getByTestId('lang-select')).toBeInTheDocument()
    for (const backend of ['auto', 'text', 'stt', 'ocr']) {
      expect(screen.getByTestId(`backend-${backend}`)).toBeInTheDocument()
    }
    for (const format of ['txt', 'md', 'srt', 'vtt', 'json', 'csv']) {
      expect(screen.getByTestId(`fmt-${format}`)).toBeInTheDocument()
    }
    expect(screen.getByTestId('fmt-all')).toBeInTheDocument()

    // 默认开：时间戳/不确定标记/标点/规范化；模型缺失时 diarize 禁用 + 安装提示
    expect(screen.getByTestId('opt-timestamps')).toBeChecked()
    expect(screen.getByTestId('opt-uncertain')).toBeChecked()
    expect(screen.getByTestId('opt-punct')).toBeChecked()
    expect(screen.getByTestId('opt-normalize')).toBeChecked()
    expect(screen.getByTestId('opt-diarize')).toBeDisabled()
    expect(screen.getByTestId('opt-diarize-hint')).toHaveTextContent('说话人模型未安装')

    // issue #8：词级切分默认关（默认自然句成段），提示常显
    expect(screen.getByTestId('opt-wordlevel')).not.toBeChecked()
    expect(screen.queryByText('词级切分（每词一段）')).toBeInTheDocument()
    expect(screen.getByTestId('opt-wordlevel-hint')).toHaveTextContent('默认按自然句成段')
  })

  it('Plan 6 T4：模型就绪时 diarize 可开关（默认开），切换写回 store', () => {
    act(() => {
      useRecognizeStore.setState({
        diarization: { available: true },
        options: { ...DEFAULT_RECOGNITION_OPTIONS, diarize: true }
      })
    })
    renderPanel()

    const checkbox = screen.getByTestId('opt-diarize')
    expect(checkbox).toBeEnabled()
    expect(checkbox).toBeChecked()
    expect(screen.getByTestId('opt-diarize-hint')).toHaveTextContent('将自动区分讲述人')

    fireEvent.click(checkbox)
    expect(useRecognizeStore.getState().options.diarize).toBe(false)
    expect(useRecognizeStore.getState().diarizeTouched).toBe(true)
    expect(screen.getByTestId('opt-diarize')).not.toBeChecked()
  })

  it('opt-wordlevel 开关翻转 store 的 options.wordSplit', () => {
    renderPanel()
    expect(useRecognizeStore.getState().options.wordSplit).toBe(false)

    fireEvent.click(screen.getByTestId('opt-wordlevel'))
    expect(useRecognizeStore.getState().options.wordSplit).toBe(true)
    expect(screen.getByTestId('opt-wordlevel')).toBeChecked()

    fireEvent.click(screen.getByTestId('opt-wordlevel'))
    expect(useRecognizeStore.getState().options.wordSplit).toBe(false)
  })

  it('canStart 还要求至少一种输出格式：全不选时开始禁用', () => {
    act(() => {
      useRecognizeStore.getState().setFile({
        path: 'D:/media/sine.wav',
        name: 'sine.wav',
        size: 0,
        kind: 'audio'
      })
    })
    renderPanel()
    expect(screen.getByTestId('start-btn')).toBeEnabled()

    // 清空默认两项 → 无输出格式 → 开始禁用
    fireEvent.click(screen.getByTestId('fmt-txt'))
    fireEvent.click(screen.getByTestId('fmt-srt'))
    expect(useRecognizeStore.getState().options.outputs).toHaveLength(0)
    expect(screen.getByTestId('start-btn')).toBeDisabled()

    // 勾回一项即恢复可开始
    fireEvent.click(screen.getByTestId('fmt-md'))
    expect(screen.getByTestId('start-btn')).toBeEnabled()
  })

  it('启动窗口（job.id 为空）取消按钮可见但禁用', () => {
    act(() => {
      useRecognizeStore.setState({
        file: { path: 'D:/media/sine.wav', name: 'sine.wav', size: 0, kind: 'audio' },
        job: { id: '', phase: 'preprocess', progress: 0 }
      })
    })
    renderPanel()
    expect(screen.queryByTestId('start-btn')).not.toBeInTheDocument()
    expect(screen.getByTestId('cancel-btn')).toBeVisible()
    expect(screen.getByTestId('cancel-btn')).toBeDisabled()
  })

  it('fmt-all 全选/清空；引擎模型缺失时显示设置提示', () => {
    act(() => {
      useRecognizeStore.setState({
        engines: [
          { id: 'whisper-base', label: 'Whisper base', available: true, modelPresent: false }
        ]
      })
    })
    renderPanel()

    fireEvent.click(screen.getByTestId('fmt-all'))
    expect(useRecognizeStore.getState().options.outputs).toHaveLength(6)
    fireEvent.click(screen.getByTestId('fmt-all'))
    expect(useRecognizeStore.getState().options.outputs).toHaveLength(0)

    expect(screen.getByTestId('engine-hint')).toHaveTextContent('模型管理')
    fireEvent.click(screen.getByTestId('engine-hint-settings'))
  })

  it('选中 approxTimeline 引擎（sensevoice）→ 显示近似时间轴提示；切回即隐藏', () => {
    act(() => {
      useRecognizeStore.setState({
        engines: [
          { id: 'whisper-base', label: 'Whisper base', available: true },
          { id: 'sensevoice', label: 'SenseVoice', available: true, approxTimeline: true }
        ],
        options: { ...DEFAULT_RECOGNITION_OPTIONS, engine: 'sensevoice' }
      })
    })
    renderPanel()

    expect(screen.getByTestId('approx-timeline-hint')).toHaveTextContent(
      '近似时间轴（无词级时间戳）'
    )
    fireEvent.change(screen.getByTestId('engine-select'), { target: { value: 'whisper-base' } })
    expect(screen.queryByTestId('approx-timeline-hint')).not.toBeInTheDocument()
  })
})

describe('RecognizePage', () => {
  function renderPage(): void {
    render(
      <MemoryRouter>
        <RecognizePage />
      </MemoryRouter>
    )
  }

  it('页面渲染标题/拖拽区/参数面板，init 拉取引擎', async () => {
    renderPage()
    expect(screen.getByTestId('recognize-title')).toHaveTextContent('识别工作台')
    expect(screen.getByTestId('recognize-dropzone')).toBeInTheDocument()
    expect(screen.getByTestId('params-panel')).toBeInTheDocument()
    await waitFor(() => expect(useRecognizeStore.getState().engines).toHaveLength(3))
  })

  it('done toast：成功文案 + isNewMaterial=false 附加同文提示', () => {
    renderPage()
    act(() => {
      useRecognizeStore.setState({
        toast: { message: 'done', variant: 'success', duplicate: true }
      })
    })
    expect(screen.getByTestId('recognize-toast')).toHaveTextContent('已收录入识别记录')
    expect(screen.getByTestId('recognize-toast-dup')).toHaveTextContent(
      '同文材料已存在，本次仅记录活动'
    )

    act(() => useRecognizeStore.getState().dismissToast())
    expect(screen.queryByTestId('recognize-toast')).not.toBeInTheDocument()
  })

  it('error 条与取消 toast 渲染', () => {
    renderPage()
    act(() => useRecognizeStore.getState().setError('ffmpeg failed (1)'))
    expect(screen.getByTestId('recognize-error')).toHaveTextContent('ffmpeg failed (1)')

    act(() => {
      useRecognizeStore.setState({
        error: null,
        toast: { message: 'canceled', variant: 'info', duplicate: false }
      })
    })
    expect(screen.getByTestId('recognize-toast')).toHaveTextContent('已取消')
  })
})
