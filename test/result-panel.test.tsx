// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { initI18n } from '../src/renderer/src/lib/i18n'
import type { RecordEntry } from '../src/shared/library'
import type { TranscriptDoc } from '../src/shared/transcript'
import {
  DEFAULT_RECOGNITION_OPTIONS,
  useRecognizeStore
} from '../src/renderer/src/state/recognize'
import { usePlayerStore } from '../src/renderer/src/state/player'
import { useToastStore } from '../src/renderer/src/state/toast'
import { AppToast } from '../src/renderer/src/components/app-toast'
import { ResultPanel } from '../src/renderer/src/modules/recognize/components/result-panel'
import RecognizePage from '../src/renderer/src/modules/recognize/page'

const record: RecordEntry = {
  id: 'rec-1',
  materialId: 'mat-1',
  createdAt: '2026-12-18T00:00:00.000Z',
  sourcePath: 'D:/media/sine.wav',
  sourceType: 'audio',
  mediaHash: 'mh',
  fingerprint: '1234567890abcdef',
  engine: 'whisper-base',
  language: 'en',
  durationMs: 4000,
  wordCount: 4,
  transcriptId: 't-1',
  status: 'ready',
  title: 'sine'
}

function makeDoc(): TranscriptDoc {
  return {
    version: 1,
    language: 'en',
    segments: [
      {
        text: 'hello world',
        start: 0,
        end: 2,
        words: [
          { text: 'hello', start: 0, end: 1 },
          { text: 'world', start: 1, end: 2, uncertain: true }
        ]
      },
      {
        text: 'second line',
        start: 2,
        end: 4,
        words: [
          { text: 'second', start: 2, end: 3 },
          { text: 'line', start: 3, end: 4 }
        ]
      }
    ]
  }
}

function makeTextDoc(): TranscriptDoc {
  return {
    version: 1,
    segments: [
      { text: 'line one', start: 0, end: 0, words: [] },
      { text: 'line two', start: 0, end: 0, words: [] }
    ]
  }
}

/** 空白正文（joinedText 去空白后为空）：TTS 按钮应整体隐藏 */
function makeEmptyTextDoc(): TranscriptDoc {
  return { version: 1, segments: [{ text: '   ', start: 0, end: 0, words: [] }] }
}

/** 手动控制的 promise（媒体失败提示需在跳转前断言） */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const material = { id: 'mat-1', category: 'other' as const, title: 'sine', activeRecordId: 'rec-1' }

/** TTS 合成桩返回值（degraded 用例以它为基础覆盖字段） */
function makeTtsResult() {
  return {
    record: {
      ...record,
      id: 'rec-tts',
      sourcePath: 'D:/cache/tts/out.wav',
      sourceType: 'tts' as const,
      transcriptId: 't-tts'
    },
    material,
    isNewMaterial: true,
    outputWavPath: 'D:/cache/tts/out.wav',
    doc: {
      version: 1 as const,
      segments: [
        {
          text: 'line one',
          start: 0,
          end: 1,
          words: [
            { text: 'line', start: 0, end: 0.5 },
            { text: 'one', start: 0.5, end: 1 }
          ]
        }
      ]
    }
  }
}

/** ResultPanel 消费的 Aurora API 子集（编辑写库 / 定位输出 / TTS 合成） */
function stubAurora() {
  const aurora = {
    library: {
      // 主进程实际会重算 wordCount；桩返回固定 9 以证明 store 回写的是 IPC 返回值
      updateTranscript: vi.fn(async (recordId: string, _doc: TranscriptDoc) => ({
        ...record,
        id: recordId,
        wordCount: 9
      }))
    },
    recognition: {
      revealOutputs: vi.fn(async () => undefined),
      engines: vi.fn(async () => ({
        engines: [],
        diarization: { available: false }
      })),
      onEvent: vi.fn(() => () => undefined)
    },
    models: { list: vi.fn(async () => []) },
    tts: {
      // degraded 为可选降级标记（R5）；桩类型显式带上以便用例覆盖
      synthesize: vi.fn<() => Promise<ReturnType<typeof makeTtsResult> & { degraded?: 'sapi' }>>(
        async () => makeTtsResult()
      )
    }
  }
  ;(window as unknown as { aurora: unknown }).aurora = aurora
  return aurora
}

function setResult(
  over: Partial<{ isNewMaterial: boolean; doc: TranscriptDoc | null; record: RecordEntry }> = {}
): void {
  useRecognizeStore.setState({
    file: null,
    options: { ...DEFAULT_RECOGNITION_OPTIONS },
    engines: [],
    job: null,
    error: null,
    toast: null,
    result: {
      record: over.record ?? record,
      material,
      isNewMaterial: over.isNewMaterial ?? true,
      outputs: ['D:/exports/sine.txt', 'D:/exports/sine.srt'],
      doc: over.doc === undefined ? makeDoc() : over.doc
    }
  })
}

/** player store 动作替换为记录调用顺序的假实现（openFileOk 控制媒体装载成败；openTranscriptImpl 可挂起） */
function stubPlayer(
  over: { openFileOk?: boolean; openTranscriptImpl?: () => Promise<boolean> } = {}
) {
  const calls: string[] = []
  const openFile = vi.fn(async (path: string): Promise<boolean> => {
    calls.push(`openFile:${path}`)
    return over.openFileOk ?? true
  })
  const openTranscript = vi.fn((_input: string | TranscriptDoc): Promise<boolean> => {
    calls.push('openTranscript')
    return over.openTranscriptImpl !== undefined ? over.openTranscriptImpl() : Promise.resolve(true)
  })
  const clearMedia = vi.fn((): void => {
    calls.push('clearMedia')
  })
  usePlayerStore.setState({ openFile, openTranscript, clearMedia })
  return { calls, openFile, openTranscript, clearMedia }
}

function renderPanel(): void {
  render(
    <MemoryRouter initialEntries={['/recognize']}>
      {/* App 根部的全局提示条（T6 降级提示）：路由切换不销毁 */}
      <AppToast />
      <Routes>
        <Route path="/recognize" element={<ResultPanel />} />
        <Route path="/teleprompter" element={<div data-testid="tp-route" />} />
      </Routes>
    </MemoryRouter>
  )
}

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  stubAurora()
  setResult()
  useToastStore.setState({ message: null })
  usePlayerStore.setState({ doc: null, media: null, info: null, clock: null, error: null })
  window.matchMedia = vi.fn().mockReturnValue({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  }) as unknown as typeof window.matchMedia
})

describe('ResultPanel 渲染', () => {
  it('Plan 6 T4：speaker 段显示「说话人 N」chip；无标记段不渲染', () => {
    const doc = makeDoc()
    doc.segments[0]!.speaker = 1
    doc.segments[1]!.speaker = 2
    setResult({ doc })
    renderPanel()
    const chips = screen.getAllByTestId('segment-speaker')
    expect(chips).toHaveLength(2)
    expect(chips[0]).toHaveTextContent('说话人 1')
    expect(chips[1]).toHaveTextContent('说话人 2')
  })

  it('无 speaker 标记：不渲染说话人 chip', () => {
    renderPanel()
    expect(screen.queryAllByTestId('segment-speaker')).toHaveLength(0)
  })

  it('段落（时间+文本）、uncertain 词高亮、指纹短码、材料徽标与输出列表', () => {
    renderPanel()
    expect(screen.getByTestId('result-panel')).toBeInTheDocument()
    expect(screen.getAllByTestId('result-segment')).toHaveLength(2)

    const first = screen.getAllByTestId('result-segment')[0]!
    expect(first).toHaveTextContent('0:00')
    expect(first).toHaveTextContent('hello world')
    expect(first).toHaveTextContent('0:02')

    // uncertain 词包 mark（透明背景 + warning 色）
    const marks = document.querySelectorAll('mark')
    expect(marks).toHaveLength(1)
    expect(marks[0]).toHaveTextContent('world')
    expect(marks[0]!.className).toContain('bg-transparent')
    expect(marks[0]!.className).toContain('text-warning')

    // 元信息：引擎/语言/时长/词数
    expect(screen.getByTestId('result-engine')).toHaveTextContent('whisper-base')
    expect(screen.getByTestId('result-language')).toHaveTextContent('en')
    expect(screen.getByTestId('result-duration')).toHaveTextContent('0:04')
    expect(screen.getByTestId('result-word-count')).toHaveTextContent('4')

    // 指纹短码 8 位
    expect(screen.getByTestId('result-fingerprint')).toHaveTextContent('12345678')
    expect(screen.getByTestId('result-fingerprint')).not.toHaveTextContent('1234567890abcdef')
    expect(screen.getByTestId('material-badge')).toHaveTextContent('新材料')

    // 输出列表：文件名 + 定位按钮
    const outputs = screen.getAllByTestId('output-item')
    expect(outputs).toHaveLength(2)
    expect(outputs[0]).toHaveTextContent('sine.txt')
    expect(outputs[1]).toHaveTextContent('sine.srt')
  })

  it('isNewMaterial=false 显示「已存在材料」；定位按钮调用 revealOutputs', async () => {
    const aurora = stubAurora()
    setResult({ isNewMaterial: false })
    renderPanel()
    expect(screen.getByTestId('material-badge')).toHaveTextContent('已存在材料')

    fireEvent.click(screen.getAllByTestId('output-reveal')[0]!)
    await waitFor(() =>
      expect(aurora.recognition.revealOutputs).toHaveBeenCalledWith('D:/exports/sine.txt')
    )
  })
})

describe('ResultPanel 段落编辑', () => {
  it('编辑文本 → 应用调用 library.updateTranscript 并回写 store（文本改动后词级时间作废）', async () => {
    const aurora = stubAurora()
    const doc = makeDoc()
    setResult({ doc })
    renderPanel()

    fireEvent.click(screen.getAllByTestId('segment-edit')[0]!)
    const textarea = screen.getByTestId('segment-edit-text')
    fireEvent.change(textarea, { target: { value: 'hello there' } })
    fireEvent.change(screen.getByTestId('segment-edit-end'), { target: { value: '3' } })
    fireEvent.click(screen.getByTestId('segment-edit-apply'))

    await waitFor(() => expect(aurora.library.updateTranscript).toHaveBeenCalledTimes(1))
    const [recordId, nextDoc] = aurora.library.updateTranscript.mock.calls[0] as unknown as [
      string,
      TranscriptDoc
    ]
    expect(recordId).toBe('rec-1')
    const edited = nextDoc.segments[0]!
    expect(edited.text).toBe('hello there')
    expect(edited.start).toBe(0)
    expect(edited.end).toBe(3)
    // 文本改动词级时间失效（词级编辑留给提词器），交由 openTranscript 重新内插
    expect(edited.words).toEqual([])
    // 未编辑的段落原样保留
    expect(nextDoc.segments[1]).toEqual(doc.segments[1])

    await waitFor(() => {
      const state = useRecognizeStore.getState()
      expect(state.result?.doc?.segments[0]?.text).toBe('hello there')
      expect(state.result?.record.wordCount).toBe(9)
    })
    expect(screen.queryByTestId('segment-edit-form')).not.toBeInTheDocument()
  })

  it('仅改起止时间：词时间按原相对位置比例重映射；空输入回退原值', async () => {
    const aurora = stubAurora()
    setResult()
    renderPanel()

    fireEvent.click(screen.getAllByTestId('segment-edit')[0]!)
    fireEvent.change(screen.getByTestId('segment-edit-end'), { target: { value: '4' } })
    fireEvent.change(screen.getByTestId('segment-edit-start'), { target: { value: '' } })
    fireEvent.click(screen.getByTestId('segment-edit-apply'))

    await waitFor(() => expect(aurora.library.updateTranscript).toHaveBeenCalledTimes(1))
    const [, nextDoc] = aurora.library.updateTranscript.mock.calls[0] as unknown as [
      string,
      TranscriptDoc
    ]
    const edited = nextDoc.segments[0]!
    expect(edited.start).toBe(0)
    expect(edited.end).toBe(4)
    // 0..2 → 0..4：hello 0-1 → 0-2，world 1-2 → 2-4（uncertain 标记保留）
    expect(edited.words[0]).toMatchObject({ text: 'hello', start: 0, end: 2 })
    expect(edited.words[1]).toMatchObject({ text: 'world', start: 2, end: 4, uncertain: true })
  })

  it('取消编辑不写库', () => {
    const aurora = stubAurora()
    renderPanel()
    fireEvent.click(screen.getAllByTestId('segment-edit')[0]!)
    fireEvent.change(screen.getByTestId('segment-edit-text'), { target: { value: 'changed' } })
    fireEvent.click(screen.getByTestId('segment-edit-cancel'))
    expect(screen.queryByTestId('segment-edit-form')).not.toBeInTheDocument()
    expect(aurora.library.updateTranscript).not.toHaveBeenCalled()
  })

  it('起止输入为负值：两个字段都钳制为 0', async () => {
    const aurora = stubAurora()
    setResult()
    renderPanel()

    fireEvent.click(screen.getAllByTestId('segment-edit')[0]!)
    fireEvent.change(screen.getByTestId('segment-edit-start'), { target: { value: '-3' } })
    fireEvent.change(screen.getByTestId('segment-edit-end'), { target: { value: '-1' } })
    fireEvent.click(screen.getByTestId('segment-edit-apply'))

    await waitFor(() => expect(aurora.library.updateTranscript).toHaveBeenCalledTimes(1))
    const [, nextDoc] = aurora.library.updateTranscript.mock.calls[0] as unknown as [
      string,
      TranscriptDoc
    ]
    const edited = nextDoc.segments[0]!
    // 未钳制时会是 start=-3 / end=-1；钳制后同步为 0 / 0
    expect(edited.start).toBe(0)
    expect(edited.end).toBe(0)
  })
})

describe('ResultPanel 送入提词器', () => {
  it('媒体源（audio）：openFile(sourcePath) → openTranscript(doc) → navigate（顺序）', async () => {
    const { calls, openFile, openTranscript } = stubPlayer()
    const doc = makeDoc()
    setResult({ doc })
    renderPanel()

    fireEvent.click(screen.getByTestId('send-to-teleprompter'))
    await waitFor(() => expect(screen.getByTestId('tp-route')).toBeInTheDocument())

    expect(calls).toEqual(['openFile:D:/media/sine.wav', 'openTranscript'])
    expect(openFile).toHaveBeenCalledWith('D:/media/sine.wav')
    expect(openTranscript).toHaveBeenCalledWith(doc)
    expect(screen.queryByTestId('media-notice')).not.toBeInTheDocument()
  })

  it('媒体源装载失败：面板内联提示「媒体不可用，仅打开文稿」，仍装载文稿并跳转', async () => {
    const pending = deferred<boolean>()
    const { calls } = stubPlayer({ openFileOk: false, openTranscriptImpl: () => pending.promise })
    setResult({ doc: makeDoc() })
    renderPanel()

    fireEvent.click(screen.getByTestId('send-to-teleprompter'))
    // openTranscript 挂起：跳转前断言提示可见（非阻塞，且不落 recognize error）
    await waitFor(() =>
      expect(screen.getByTestId('media-notice')).toHaveTextContent('媒体不可用，仅打开文稿')
    )
    expect(useRecognizeStore.getState().error).toBeNull()
    pending.resolve(true)
    await waitFor(() => expect(screen.getByTestId('tp-route')).toBeInTheDocument())
    expect(calls).toEqual(['openFile:D:/media/sine.wav', 'openTranscript'])
  })

  it('tts 源（doc 有 words）：openFile(合成 wav) 装载真实练习音频 → openTranscript → 跳转', async () => {
    const { calls } = stubPlayer()
    setResult({ record: { ...record, sourceType: 'tts', sourcePath: 'D:/cache/tts/old.wav' } })
    renderPanel()

    fireEvent.click(screen.getByTestId('send-to-teleprompter'))
    await waitFor(() => expect(screen.getByTestId('tp-route')).toBeInTheDocument())
    expect(calls).toEqual(['openFile:D:/cache/tts/old.wav', 'openTranscript'])
  })

  it('text 源（words 为空、文本非空）：隐藏送入按钮，显示 TTS 合成后练习 → 合成后 openFile(wav)+openTranscript(doc)+跳转', async () => {
    const aurora = stubAurora()
    const { calls } = stubPlayer()
    setResult({ record: { ...record, sourceType: 'text', language: 'en' }, doc: makeTextDoc() })
    renderPanel()

    expect(screen.queryByTestId('send-to-teleprompter')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('tts-practice'))
    await waitFor(() => expect(screen.getByTestId('tp-route')).toBeInTheDocument())

    expect(aurora.tts.synthesize).toHaveBeenCalledWith({
      text: 'line one\nline two',
      language: 'en',
      titleHint: 'sine'
    })
    expect(calls).toEqual(['openFile:D:/cache/tts/out.wav', 'openTranscript'])
  })

  it('TTS 合成降级 SAPI（degraded 标记）：显示「已降级为系统语音」toast，交接照常', async () => {
    const aurora = stubAurora()
    aurora.tts.synthesize.mockResolvedValueOnce({ ...makeTtsResult(), degraded: 'sapi' as const })
    const { calls } = stubPlayer()
    setResult({ record: { ...record, sourceType: 'text', language: 'en' }, doc: makeTextDoc() })
    renderPanel()

    fireEvent.click(screen.getByTestId('tts-practice'))
    await waitFor(() => expect(screen.getByTestId('tp-route')).toBeInTheDocument())

    // toast 在路由切换后仍可见（AppToast 位于 Routes 之外）
    expect(screen.getByTestId('app-toast')).toHaveTextContent('已降级为系统语音')
    expect(calls).toEqual(['openFile:D:/cache/tts/out.wav', 'openTranscript'])
  })

  it('TTS 合成未降级：不显示降级提示', async () => {
    stubAurora()
    stubPlayer()
    setResult({ record: { ...record, sourceType: 'text', language: 'en' }, doc: makeTextDoc() })
    renderPanel()

    fireEvent.click(screen.getByTestId('tts-practice'))
    await waitFor(() => expect(screen.getByTestId('tp-route')).toBeInTheDocument())

    expect(screen.queryByTestId('app-toast')).not.toBeInTheDocument()
  })

  it('text 源空白正文：TTS 按钮整体隐藏（只剩仅打开提词器）', () => {
    stubPlayer()
    setResult({ record: { ...record, sourceType: 'text' }, doc: makeEmptyTextDoc() })
    renderPanel()

    expect(screen.queryByTestId('send-to-teleprompter')).not.toBeInTheDocument()
    expect(screen.queryByTestId('tts-practice')).not.toBeInTheDocument()
    expect(screen.getByTestId('open-only')).toBeInTheDocument()
  })

  it('audio 源无词正文：TTS 按钮同样隐藏（wantsMedia 不走合成）', () => {
    stubPlayer()
    setResult({ doc: makeEmptyTextDoc() })
    renderPanel()

    expect(screen.queryByTestId('tts-practice')).not.toBeInTheDocument()
    expect(screen.getByTestId('open-only')).toBeInTheDocument()
  })

  it('「仅打开提词器」：先 clearMedia 再 openTranscript + 跳转', async () => {
    const { calls } = stubPlayer()
    setResult()
    renderPanel()

    fireEvent.click(screen.getByTestId('open-only'))
    await waitFor(() => expect(screen.getByTestId('tp-route')).toBeInTheDocument())
    expect(calls).toEqual(['clearMedia', 'openTranscript'])
  })
})

describe('RecognizePage 结果态', () => {
  it('job=null 且 result 存在：结果面板占据主区、拖拽区隐藏；「再识别一段」重置回拖拽区', async () => {
    useRecognizeStore.getState().reset()
    render(
      <MemoryRouter>
        <RecognizePage />
      </MemoryRouter>
    )
    expect(screen.getByTestId('recognize-dropzone')).toBeInTheDocument()
    expect(screen.queryByTestId('result-panel')).not.toBeInTheDocument()

    act(() => setResult())
    expect(screen.getByTestId('result-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('recognize-dropzone')).not.toBeInTheDocument()
    expect(screen.queryByTestId('recognize-params-card')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('recognize-again'))
    expect(useRecognizeStore.getState().result).toBeNull()
    expect(useRecognizeStore.getState().file).toBeNull()
    expect(screen.getByTestId('recognize-dropzone')).toBeInTheDocument()
  })
})
