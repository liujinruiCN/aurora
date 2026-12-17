// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { useToastStore } from '../src/renderer/src/state/toast'
import type { MediaInfo } from '../src/shared/media'
import type { ToolboxProgressEvent, ToolboxRunInput } from '../src/shared/toolbox'
import ToolboxPage from '../src/renderer/src/modules/toolbox/page'

const WAV = 'D:/media/sine.wav'

function mediaInfo(): MediaInfo {
  return {
    path: WAV,
    durationMs: 3000,
    hasAudio: true,
    hasVideo: false,
    audioCodec: 'pcm_s16le',
    container: 'wav',
    sampleRate: 44100,
    bitDepth: 16,
    engineHint: 'media'
  }
}

/** 页面消费的 Aurora API 子集；emit 手动推送进度事件 */
function stubAurora() {
  let progressCb: ((event: ToolboxProgressEvent) => void) | null = null
  const aurora = {
    dialog: { open: vi.fn(async () => [WAV]) },
    media: { probe: vi.fn(async () => mediaInfo()) },
    toolbox: {
      run: vi.fn(async (_input: ToolboxRunInput) => ({ taskId: 'task-1' })),
      reveal: vi.fn(async () => undefined),
      onProgress: vi.fn((cb: (event: ToolboxProgressEvent) => void) => {
        progressCb = cb
        return (): void => {
          progressCb = null
        }
      })
    }
  }
  ;(window as unknown as { aurora: unknown }).aurora = aurora
  return {
    aurora,
    emit: (event: ToolboxProgressEvent): void => {
      if (progressCb === null) throw new Error('progress listener not attached')
      act(() => progressCb?.(event))
    }
  }
}

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  useToastStore.setState({ message: null })
  document.documentElement.dataset.theme = 'dark'
})

async function pickFile(): Promise<void> {
  fireEvent.click(screen.getByTestId('toolbox-pick'))
  await waitFor(() => expect(screen.getByTestId('toolbox-file')).toHaveTextContent(WAV))
}

describe('ToolboxPage', () => {
  it('渲染四张操作卡，默认转换选中；未选文件时运行按钮禁用', () => {
    stubAurora()
    render(<ToolboxPage />)
    expect(screen.getByTestId('toolbox-page')).toBeInTheDocument()
    for (const id of ['convert', 'extract', 'trim', 'loudnorm']) {
      expect(screen.getByTestId(`toolbox-task-${id}`)).toBeInTheDocument()
    }
    expect(screen.getByTestId('toolbox-task-convert')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('toolbox-run')).toBeDisabled()
  })

  it('选择文件走 dialog media 并 probe 回填时长与裁剪终点', async () => {
    const { aurora } = stubAurora()
    render(<ToolboxPage />)
    await pickFile()
    expect(aurora.dialog.open).toHaveBeenCalledWith('media')
    expect(aurora.media.probe).toHaveBeenCalledWith(WAV)
    expect(screen.getByTestId('toolbox-duration')).toHaveTextContent('3.0')
    fireEvent.click(screen.getByTestId('toolbox-task-trim'))
    expect(screen.getByTestId('toolbox-trim-start')).toHaveValue(0)
    expect(screen.getByTestId('toolbox-trim-end')).toHaveValue(3)
  })

  it('转换：切换目标格式后运行，调用 toolbox.run 携带 task/path/options', async () => {
    const { aurora } = stubAurora()
    render(<ToolboxPage />)
    await pickFile()
    fireEvent.change(screen.getByTestId('toolbox-format'), { target: { value: 'flac' } })
    fireEvent.click(screen.getByTestId('toolbox-run'))
    await waitFor(() =>
      expect(aurora.toolbox.run).toHaveBeenCalledWith({
        task: 'convert',
        path: WAV,
        options: { targetFormat: 'flac' }
      })
    )
  })

  it('裁剪：非法区间本地拦截并 toast；合法区间透传', async () => {
    const { aurora } = stubAurora()
    render(<ToolboxPage />)
    await pickFile()
    fireEvent.click(screen.getByTestId('toolbox-task-trim'))

    // 非法区间：start >= end → 不触达 IPC，toast 提示
    fireEvent.change(screen.getByTestId('toolbox-trim-start'), { target: { value: '2' } })
    fireEvent.change(screen.getByTestId('toolbox-trim-end'), { target: { value: '1' } })
    fireEvent.click(screen.getByTestId('toolbox-run'))
    expect(useToastStore.getState().message).toContain('裁剪区间无效')
    expect(aurora.toolbox.run).not.toHaveBeenCalled()

    fireEvent.change(screen.getByTestId('toolbox-trim-start'), { target: { value: '0.5' } })
    fireEvent.change(screen.getByTestId('toolbox-trim-end'), { target: { value: '1.5' } })
    fireEvent.click(screen.getByTestId('toolbox-run'))
    await waitFor(() =>
      expect(aurora.toolbox.run).toHaveBeenCalledWith({
        task: 'trim',
        path: WAV,
        options: { startSec: 0.5, endSec: 1.5 }
      })
    )
  })

  it('进度事件更新进度条；done 显示输出路径并 toast，可打开目录', async () => {
    const { aurora, emit } = stubAurora()
    render(<ToolboxPage />)
    await pickFile()
    fireEvent.click(screen.getByTestId('toolbox-run'))
    await waitFor(() => expect(aurora.toolbox.run).toHaveBeenCalledTimes(1))

    emit({ taskId: 'task-1', progress: 0.4 })
    expect(screen.getByTestId('toolbox-progress-bar')).toHaveAttribute('data-progress', '40')

    emit({
      taskId: 'task-1',
      progress: 1,
      done: true,
      outputPath: 'D:/media/aurora-toolbox/sine.mp3'
    })
    expect(screen.getByTestId('toolbox-output-path')).toHaveTextContent(
      'D:/media/aurora-toolbox/sine.mp3'
    )
    expect(useToastStore.getState().message).toBe('处理完成，输出已保存')
    expect(screen.getByTestId('toolbox-run')).not.toBeDisabled()

    fireEvent.click(screen.getByTestId('toolbox-reveal'))
    expect(aurora.toolbox.reveal).toHaveBeenCalledWith('D:/media/aurora-toolbox/sine.mp3')
  })

  it('done+error：展示错误行并 toast 失败信息', async () => {
    const { aurora, emit } = stubAurora()
    render(<ToolboxPage />)
    await pickFile()
    fireEvent.click(screen.getByTestId('toolbox-run'))
    await waitFor(() => expect(aurora.toolbox.run).toHaveBeenCalledTimes(1))

    emit({ taskId: 'task-1', progress: 0, done: true, error: 'ffmpeg failed (1)' })
    await waitFor(() =>
      expect(screen.getByTestId('toolbox-error')).toHaveTextContent('ffmpeg failed (1)')
    )
    expect(useToastStore.getState().message).toContain('ffmpeg failed (1)')
  })
})
