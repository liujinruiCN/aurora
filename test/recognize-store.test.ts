import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuroraApi } from '../src/shared/ipc'
import type { EnginesPayload, JobEvent } from '../src/shared/recognition'

type Listener = (event: JobEvent) => void

/**
 * 假 Aurora API：记录 onEvent 监听器（识别服务广播）与 recognition.start/cancel 调用。
 * 仅实现 store 消费的部分，其余以最小桩满足类型。
 */
function makeFakeAurora() {
  const listeners: Listener[] = []
  const aurora = {
    recognition: {
      start: vi.fn(async (_input: { path: string }) => ({ jobId: 'job-1' })),
      cancel: vi.fn(async (_jobId: string) => undefined),
      engines: vi.fn(async (): Promise<EnginesPayload> => ({
        engines: [
          { id: 'whisper-base' as const, label: 'Whisper base', available: true },
          { id: 'sensevoice' as const, label: 'SenseVoice', available: true, approxTimeline: true },
          { id: 'paraformer-zh' as const, label: 'Paraformer zh', available: true },
          { id: 'text' as const, label: 'Text import', available: true },
          { id: 'ocr' as const, label: 'OCR', available: false, reason: 'missing language packs' }
        ],
        diarization: { available: true }
      })),
      onEvent: vi.fn((cb: Listener) => {
        listeners.push(cb)
        return () => {
          const index = listeners.indexOf(cb)
          if (index >= 0) listeners.splice(index, 1)
        }
      })
    },
    models: {
      list: vi.fn(async () => [
        {
          id: 'whisper-base' as const,
          kind: 'whisper' as const,
          fileName: 'ggml-base.bin',
          path: 'D:/models/ggml-base.bin',
          present: true,
          sizeBytes: 147951465,
          mtimeMs: 1
        },
        {
          id: 'sensevoice' as const,
          kind: 'asr' as const,
          fileName: 'model.int8.onnx',
          path: 'D:/models/sensevoice',
          present: true,
          sizeBytes: 100,
          mtimeMs: 2
        },
        {
          id: 'paraformer-zh' as const,
          kind: 'asr' as const,
          fileName: 'model.int8.onnx',
          path: 'D:/models/paraformer-zh',
          present: false,
          sizeBytes: null,
          mtimeMs: null
        }
      ])
    }
  }
  return {
    aurora,
    listeners,
    emit: (event: JobEvent): void => {
      for (const listener of listeners) listener(event)
    }
  }
}

async function loadStore(fake: ReturnType<typeof makeFakeAurora>) {
  vi.resetModules()
  vi.stubGlobal('window', { aurora: fake.aurora as unknown as AuroraApi })
  const mod = await import('../src/renderer/src/state/recognize')
  return mod
}

function doneEvent(over: Partial<JobEvent> = {}): JobEvent {
  return {
    jobId: 'job-1',
    phase: 'done',
    progress: 1,
    record: {
      id: 'rec-1',
      materialId: 'mat-1',
      createdAt: '2026-12-18T00:00:00.000Z',
      sourcePath: 'C:/media/a.wav',
      sourceType: 'audio',
      mediaHash: 'h',
      fingerprint: 'f',
      engine: 'whisper-base',
      language: 'en',
      durationMs: 2000,
      wordCount: 3,
      transcriptId: 't-1',
      status: 'ready',
      title: 'a'
    },
    material: { id: 'f', category: 'other', title: 'a', activeRecordId: 'rec-1' },
    isNewMaterial: true,
    outputs: ['C:/exports/a.txt'],
    ...over
  }
}

describe('useRecognizeStore', () => {
  let fake: ReturnType<typeof makeFakeAurora>

  beforeEach(() => {
    fake = makeFakeAurora()
  })

  it('init 只订阅一次事件，并把 engines 与 models.list 资产提示合并', async () => {
    const { useRecognizeStore } = await loadStore(fake)
    await useRecognizeStore.getState().init()
    await useRecognizeStore.getState().init()
    expect(fake.aurora.recognition.onEvent).toHaveBeenCalledTimes(1)

    const engines = useRecognizeStore.getState().engines
    expect(engines).toHaveLength(5)
    // whisper-base：engines 未探测模型文件 → 用 models.list present 提示
    expect(engines.find((e) => e.id === 'whisper-base')?.modelPresent).toBe(true)
    // sherpa 质量 ASR（sensevoice/paraformer-zh）同用 models.list 资产探测：
    // 缺模型时 params-panel 显示本地化 recognize.modelHint 而非后端英文 reason
    expect(engines.find((e) => e.id === 'sensevoice')?.modelPresent).toBe(true)
    expect(engines.find((e) => e.id === 'paraformer-zh')?.modelPresent).toBe(false)
    // ocr：后端原因透传
    expect(engines.find((e) => e.id === 'ocr')).toMatchObject({
      available: false,
      reason: 'missing language packs'
    })
    // text：非模型引擎不带 modelPresent
    expect(engines.find((e) => e.id === 'text')?.modelPresent).toBeUndefined()
  })

  it('Ruling U6：模型就绪时 diarize 默认开；手动关闭后本会话不再被覆盖', async () => {
    const { useRecognizeStore } = await loadStore(fake)
    await useRecognizeStore.getState().init()
    expect(useRecognizeStore.getState().diarization).toEqual({ available: true })
    expect(useRecognizeStore.getState().options.diarize).toBe(true)
    expect(useRecognizeStore.getState().diarizeTouched).toBe(false)

    useRecognizeStore.getState().setDiarize(false)
    expect(useRecognizeStore.getState().diarizeTouched).toBe(true)
    expect(useRecognizeStore.getState().options.diarize).toBe(false)

    // 再次加载引擎（模型仍就绪）也不覆盖用户选择
    await useRecognizeStore.getState().loadEngines()
    expect(useRecognizeStore.getState().options.diarize).toBe(false)
  })

  it('模型未就绪：diarize 保持关（availability false 透传）', async () => {
    const { useRecognizeStore } = await loadStore(fake)
    fake.aurora.recognition.engines.mockResolvedValueOnce({
      engines: [{ id: 'whisper-base' as const, label: 'Whisper base', available: true }],
      diarization: { available: false, reason: 'diarization models missing' }
    })
    await useRecognizeStore.getState().init()
    expect(useRecognizeStore.getState().diarization).toEqual({
      available: false,
      reason: 'diarization models missing'
    })
    expect(useRecognizeStore.getState().options.diarize).toBe(false)
  })

  it('任务事件按 phases 映射 job；done → result + success toast；取消 → info toast', async () => {
    const { useRecognizeStore } = await loadStore(fake)
    useRecognizeStore.getState().setFile({
      path: 'C:/media/a.wav',
      name: 'a.wav',
      size: 10,
      kind: 'audio'
    })
    await useRecognizeStore.getState().start()
    expect(useRecognizeStore.getState().job).toMatchObject({ id: 'job-1' })

    fake.emit({ jobId: 'job-1', phase: 'recognize', progress: 0.42 })
    expect(useRecognizeStore.getState().job).toMatchObject({ phase: 'recognize', progress: 0.42 })

    fake.emit(doneEvent())
    const state = useRecognizeStore.getState()
    expect(state.job).toBeNull()
    expect(state.result).toMatchObject({ isNewMaterial: true, outputs: ['C:/exports/a.txt'] })
    expect(state.toast).toEqual({ message: 'done', variant: 'success', duplicate: false })

    // 另起一次任务再取消
    await useRecognizeStore.getState().start()
    fake.emit({ jobId: 'job-1', phase: 'error', progress: 0, error: 'canceled' })
    expect(useRecognizeStore.getState().job).toBeNull()
    expect(useRecognizeStore.getState().toast).toEqual({
      message: 'canceled',
      variant: 'info',
      duplicate: false
    })
    expect(useRecognizeStore.getState().error).toBeNull()
  })

  it('done 且 isNewMaterial=false 时 toast.duplicate=true（同文材料提示）', async () => {
    const { useRecognizeStore } = await loadStore(fake)
    useRecognizeStore.getState().setFile({ path: 'C:/a.txt', name: 'a.txt', size: 1, kind: 'text' })
    await useRecognizeStore.getState().start()
    fake.emit(doneEvent({ isNewMaterial: false }))
    expect(useRecognizeStore.getState().toast).toEqual({
      message: 'done',
      variant: 'success',
      duplicate: true
    })
  })

  it('error 事件（非取消）写入 error 字符串并结束任务', async () => {
    const { useRecognizeStore } = await loadStore(fake)
    useRecognizeStore.getState().setFile({ path: 'C:/a.txt', name: 'a.txt', size: 1, kind: 'text' })
    await useRecognizeStore.getState().start()
    fake.emit({ jobId: 'job-1', phase: 'error', progress: 0, error: 'ffmpeg failed (1)' })
    const state = useRecognizeStore.getState()
    expect(state.job).toBeNull()
    expect(state.error).toBe('ffmpeg failed (1)')
    expect(state.result).toBeNull()
    expect(state.toast).toBeNull()
  })

  it('忽略与当前任务 id 不匹配的事件', async () => {
    const { useRecognizeStore } = await loadStore(fake)
    useRecognizeStore.getState().setFile({ path: 'C:/a.txt', name: 'a.txt', size: 1, kind: 'text' })
    await useRecognizeStore.getState().start()
    fake.emit({ jobId: 'other-job', phase: 'done', progress: 1 })
    expect(useRecognizeStore.getState().result).toBeNull()
    expect(useRecognizeStore.getState().job).not.toBeNull()
  })

  it('setFile 按扩展名判 kind，并在引擎不兼容时自动切换（text→text、音频→whisper）', async () => {
    const { useRecognizeStore, fileKindOf } = await loadStore(fake)
    expect(fileKindOf('D:/x/lesson.TXT')).toBe('text')
    expect(fileKindOf('D:/x/clip.mkv')).toBe('video')
    expect(fileKindOf('D:/x/scan.webp')).toBe('image')
    expect(fileKindOf('D:/x/readme.xyz')).toBe('unknown')

    useRecognizeStore.getState().setFile({ path: 'D:/x/a.txt', name: 'a.txt', size: 1, kind: 'text' })
    expect(useRecognizeStore.getState().options.engine).toBe('text')

    useRecognizeStore.getState().setFile({ path: 'D:/x/b.wav', name: 'b.wav', size: 1, kind: 'audio' })
    expect(useRecognizeStore.getState().options.engine).toBe('whisper-base')

    useRecognizeStore.getState().setFile(null)
    expect(useRecognizeStore.getState().file).toBeNull()
  })

  it('start 需要文件；调用 recognition.start 透传 path+options；cancel 按 jobId', async () => {
    const { useRecognizeStore } = await loadStore(fake)
    await useRecognizeStore.getState().start()
    expect(fake.aurora.recognition.start).not.toHaveBeenCalled()

    useRecognizeStore.getState().setFile({ path: 'C:/media/a.wav', name: 'a.wav', size: 9, kind: 'audio' })
    await useRecognizeStore.getState().start()
    expect(fake.aurora.recognition.start).toHaveBeenCalledTimes(1)
    const [input] = fake.aurora.recognition.start.mock.calls[0] as unknown as [
      { path: string; options: { engine: string } }
    ]
    expect(input.path).toBe('C:/media/a.wav')
    expect(input.options.engine).toBe('whisper-base')

    await useRecognizeStore.getState().cancel()
    expect(fake.aurora.recognition.cancel).toHaveBeenCalledWith('job-1')
  })

  it('启动窗口派生态：job.id 为空时 isStarting=true、cancel 不发起；id 回填后可取消', async () => {
    const { useRecognizeStore, isStarting } = await loadStore(fake)
    let resolveStart!: (value: { jobId: string }) => void
    fake.aurora.recognition.start.mockImplementationOnce(
      () =>
        new Promise<{ jobId: string }>((resolve) => {
          resolveStart = resolve
        })
    )
    useRecognizeStore.getState().setFile({
      path: 'C:/media/a.wav',
      name: 'a.wav',
      size: 9,
      kind: 'audio'
    })
    const pending = useRecognizeStore.getState().start()
    expect(isStarting(useRecognizeStore.getState())).toBe(true)
    expect(useRecognizeStore.getState().job).toMatchObject({ id: '', phase: 'preprocess' })

    // 启动窗口内取消无效（无 jobId 可取消）
    await useRecognizeStore.getState().cancel()
    expect(fake.aurora.recognition.cancel).not.toHaveBeenCalled()

    resolveStart({ jobId: 'job-1' })
    await pending
    expect(isStarting(useRecognizeStore.getState())).toBe(false)
    await useRecognizeStore.getState().cancel()
    expect(fake.aurora.recognition.cancel).toHaveBeenCalledWith('job-1')
  })

  it('done 事件携带 doc 存入 result；setResultDoc 回写正文与记录（无 result 时 no-op）', async () => {
    const { useRecognizeStore } = await loadStore(fake)
    const doc = {
      version: 1 as const,
      segments: [
        { text: 'hi', start: 0, end: 1, words: [{ text: 'hi', start: 0, end: 1 }] }
      ]
    }
    useRecognizeStore.getState().setFile({ path: 'C:/a.wav', name: 'a.wav', size: 1, kind: 'audio' })
    await useRecognizeStore.getState().start()
    fake.emit(doneEvent({ doc }))
    expect(useRecognizeStore.getState().result?.doc).toEqual(doc)

    const nextDoc = { ...doc, segments: [{ ...doc.segments[0]!, text: 'yo' }] }
    const updated = { ...doneEvent().record!, wordCount: 7 }
    useRecognizeStore.getState().setResultDoc(nextDoc, updated)
    expect(useRecognizeStore.getState().result?.doc).toEqual(nextDoc)
    expect(useRecognizeStore.getState().result?.record.wordCount).toBe(7)

    // 结果已重置：setResultDoc 不重建 result
    useRecognizeStore.getState().reset()
    useRecognizeStore.getState().setResultDoc(nextDoc, updated)
    expect(useRecognizeStore.getState().result).toBeNull()
  })

  it('patchOptions 合并输出格式（去重并按固定顺序）；reset 清空任务态', async () => {
    const { useRecognizeStore } = await loadStore(fake)
    useRecognizeStore.getState().patchOptions({ outputs: ['srt', 'txt', 'srt'] })
    expect(useRecognizeStore.getState().options.outputs).toEqual(['txt', 'srt'])
    useRecognizeStore.getState().patchOptions({ timestamps: false })
    expect(useRecognizeStore.getState().options.timestamps).toBe(false)

    fake.emit({ jobId: 'job-x', phase: 'error', progress: 0, error: 'boom' })
    useRecognizeStore.getState().setError('oops')
    useRecognizeStore.getState().reset()
    const state = useRecognizeStore.getState()
    expect(state.job).toBeNull()
    expect(state.result).toBeNull()
    expect(state.error).toBeNull()
    expect(state.toast).toBeNull()
  })
})
