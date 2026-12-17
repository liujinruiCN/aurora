// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import type { ModelProgressEvent, ModelStatus } from '../src/shared/models'
import { useToastStore } from '../src/renderer/src/state/toast'
import { ModelManager } from '../src/renderer/src/components/model-manager'

function status(over: Partial<ModelStatus> & { id: ModelStatus['id'] }): ModelStatus {
  return {
    kind: over.id === 'whisper-base' ? 'whisper' : 'tts',
    fileName: `${over.id}.bin`,
    path: `D:/models/${over.id}.bin`,
    present: false,
    sizeBytes: null,
    mtimeMs: null,
    ...over
  }
}

/** 列表基线：whisper 已安装，MeloTTS 语音包缺失 */
function defaultStatuses(): ModelStatus[] {
  return [
    status({ id: 'whisper-base', present: true, sizeBytes: 147951465, mtimeMs: 1 }),
    status({ id: 'tts-melo', fileName: 'model.onnx', path: 'D:/models/tts-zh' })
  ]
}

interface StubOptions {
  statuses?: ModelStatus[]
  importResult?: string | null
}

/** model-manager 消费的 Aurora API 子集（进度订阅可手动 emit） */
function stubAurora(options: StubOptions = {}) {
  let progressCb: ((event: ModelProgressEvent) => void) | null = null
  const unsubscribe = vi.fn(() => {
    progressCb = null
  })
  const statuses = options.statuses ?? defaultStatuses()
  const aurora = {
    models: {
      list: vi.fn(async () => statuses.map((item) => ({ ...item }))),
      download: vi.fn(async () => undefined),
      import: vi.fn(
        async (): Promise<string | null> =>
          options.importResult === undefined ? 'D:/downloads/model.onnx' : options.importResult
      ),
      remove: vi.fn(async () => undefined),
      onProgress: vi.fn((cb: (event: ModelProgressEvent) => void) => {
        progressCb = cb
        return unsubscribe
      })
    }
  }
  ;(window as unknown as { aurora: unknown }).aurora = aurora
  return {
    aurora,
    unsubscribe,
    emitProgress(event: ModelProgressEvent): void {
      act(() => progressCb?.(event))
    }
  }
}

async function waitRows(): Promise<void> {
  await screen.findByTestId('model-row-whisper-base')
  expect(screen.getByTestId('model-row-tts-melo')).toBeInTheDocument()
}

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  useToastStore.setState({ message: null })
})

describe('ModelManager', () => {
  it('按 catalog 渲染状态矩阵：present 行只有删除，missing 行有下载+导入', async () => {
    stubAurora()
    render(<ModelManager />)
    await waitRows()

    const whisper = screen.getByTestId('model-row-whisper-base')
    expect(within(whisper).getByTestId('model-status-whisper-base')).toHaveTextContent('已安装')
    expect(within(whisper).getByTestId('model-remove-whisper-base')).toBeInTheDocument()
    expect(within(whisper).queryByTestId('model-download-whisper-base')).toBeNull()
    expect(within(whisper).queryByTestId('model-import-whisper-base')).toBeNull()
    // 已安装显示实际大小（141 MB 量级）与人类可读类型
    expect(whisper).toHaveTextContent('语音识别')
    expect(whisper).toHaveTextContent(/141/)

    const melo = screen.getByTestId('model-row-tts-melo')
    expect(within(melo).getByTestId('model-status-tts-melo')).toHaveTextContent('未安装')
    expect(within(melo).getByTestId('model-download-tts-melo')).toBeInTheDocument()
    expect(within(melo).getByTestId('model-import-tts-melo')).toBeInTheDocument()
    expect(within(melo).queryByTestId('model-remove-tts-melo')).toBeNull()
    // 缺失时展示期望大小（归档 167006755 字节 ≈ 159 MB）
    expect(melo).toHaveTextContent(/159/)

    // 说明脚注：tessdata 与 TTS 目录不在此列表管理
    const notes = screen.getByTestId('model-notes')
    expect(notes).toHaveTextContent('tessdata')
    expect(notes).toHaveTextContent('tts-zh')
  })

  it('下载点击触发 IPC，进度事件更新进度条，done 后刷新列表并提示', async () => {
    const stub = stubAurora()
    render(<ModelManager />)
    await waitRows()

    fireEvent.click(screen.getByTestId('model-download-tts-melo'))
    expect(stub.aurora.models.download).toHaveBeenCalledWith('tts-melo')
    // 下载中：按钮禁用，进度条从 0% 开始
    expect(screen.getByTestId('model-download-tts-melo')).toBeDisabled()
    expect(screen.getByTestId('model-progress-tts-melo')).toBeInTheDocument()

    stub.emitProgress({ id: 'tts-melo', received: 83503377, total: 167006755 })
    const bar = screen.getByTestId('model-progress-bar-tts-melo')
    expect(bar).toHaveAttribute('data-progress', '50')
    expect(bar).toHaveStyle({ width: '50%' })

    stub.emitProgress({
      id: 'tts-melo',
      received: 167006755,
      total: 167006755,
      done: true
    })
    await waitFor(() => expect(screen.queryByTestId('model-progress-tts-melo')).toBeNull())
    await waitFor(() => expect(stub.aurora.models.list).toHaveBeenCalledTimes(2))
    expect(useToastStore.getState().message).toContain('下载完成')
    expect(useToastStore.getState().message).toContain('MeloTTS 中英语音包')
  })

  it('下载失败事件清除进度并提示错误', async () => {
    const stub = stubAurora()
    render(<ModelManager />)
    await waitRows()

    fireEvent.click(screen.getByTestId('model-download-tts-melo'))
    stub.emitProgress({ id: 'tts-melo', received: 0, total: null, done: true, error: 'boom' })
    await waitFor(() => expect(screen.queryByTestId('model-progress-tts-melo')).toBeNull())
    expect(useToastStore.getState().message).toContain('下载失败')
    expect(useToastStore.getState().message).toContain('boom')
  })

  it('导入取消（null）不刷新不提示；导入成功提示并刷新', async () => {
    const canceled = stubAurora({ importResult: null })
    const { unmount } = render(<ModelManager />)
    await waitRows()

    fireEvent.click(screen.getByTestId('model-import-tts-melo'))
    await waitFor(() => expect(canceled.aurora.models.import).toHaveBeenCalledWith('tts-melo'))
    expect(useToastStore.getState().message).toBeNull()
    expect(canceled.aurora.models.list).toHaveBeenCalledTimes(1)
    unmount()

    const ok = stubAurora()
    render(<ModelManager />)
    await waitRows()
    fireEvent.click(screen.getByTestId('model-import-tts-melo'))
    await waitFor(() => expect(ok.aurora.models.list).toHaveBeenCalledTimes(2))
    expect(useToastStore.getState().message).toContain('导入完成')
    expect(useToastStore.getState().message).toContain('MeloTTS 中英语音包')
  })

  it('删除需行内二次确认：取消不删除，确认后调用 remove 并刷新', async () => {
    const stub = stubAurora()
    render(<ModelManager />)
    await waitRows()

    fireEvent.click(screen.getByTestId('model-remove-whisper-base'))
    expect(screen.getByTestId('model-confirm-remove-whisper-base')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('model-cancel-remove-whisper-base'))
    expect(stub.aurora.models.remove).not.toHaveBeenCalled()
    expect(screen.getByTestId('model-remove-whisper-base')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('model-remove-whisper-base'))
    fireEvent.click(screen.getByTestId('model-confirm-remove-whisper-base'))
    await waitFor(() =>
      expect(stub.aurora.models.remove).toHaveBeenCalledWith('whisper-base')
    )
    await waitFor(() => expect(stub.aurora.models.list).toHaveBeenCalledTimes(2))
    expect(useToastStore.getState().message).toContain('已删除')
  })

  it('卸载时退订进度事件', async () => {
    const stub = stubAurora()
    const { unmount } = render(<ModelManager />)
    await waitRows()
    unmount()
    expect(stub.unsubscribe).toHaveBeenCalled()
  })
})
