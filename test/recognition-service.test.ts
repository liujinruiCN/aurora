import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  EngineId,
  JobEvent,
  RecognitionOptions
} from '../src/shared/recognition'
import type {
  ProviderInput,
  ProviderRecognizeOptions,
  RecognitionProvider,
  RecognizeContext
} from '../src/shared/providers'
import type { TranscriptDoc } from '../src/shared/transcript'
import type { SpeakerTurn } from '../src/shared/transcript/speakers'
import { parseSrt } from '../src/shared/transcript/parse-srt'
import { createLibraryService, type LibraryService } from '../src/main/services/library'
import { createOcrProvider, missingOcrLanguages, type OcrPageLike } from '../src/main/services/providers/ocr'
import { createTextProvider } from '../src/main/services/providers/text'
import {
  createRecognitionService,
  resolveRecognitionBackend,
  type RecognitionDiarizer,
  type RecognitionService,
  type RecognitionServiceDeps
} from '../src/main/services/recognition'

const bins = join(process.cwd(), 'resources', 'bin')
const ffmpegBin = join(bins, 'ffmpeg.exe')
const hasFfmpeg = existsSync(ffmpegBin)
const mediaTmp = join(process.cwd(), 'test', '.tmp-recognition')
const sineWav = join(mediaTmp, 'sine.wav')

beforeAll(() => {
  if (!hasFfmpeg) return
  mkdirSync(mediaTmp, { recursive: true })
  execFileSync(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', sineWav], {
    stdio: 'ignore'
  })
})
afterAll(() => rmSync(mediaTmp, { recursive: true, force: true }))

// ---------------------------------------------------------------- helpers

interface CallRecord {
  input: ProviderInput
  opts?: ProviderRecognizeOptions
}

interface FakeProvider extends RecognitionProvider {
  calls: CallRecord[]
}

/** 假 provider：记录调用入参，识别行为由 handler 注入 */
function fakeProvider(
  id: EngineId,
  label: string,
  handler: (input: ProviderInput, ctx: RecognizeContext) => Promise<TranscriptDoc>
): FakeProvider {
  const calls: CallRecord[] = []
  return {
    id,
    label,
    calls,
    supports(options: RecognitionOptions) {
      return options.engine === id
        ? { ok: true }
        : { ok: false, reason: `fake provider cannot run engine '${options.engine}'` }
    },
    async recognize(input, ctx, opts) {
      calls.push({ input, opts })
      return handler(input, ctx)
    }
  }
}

function deferred<T = void>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface FakeDiarizer extends RecognitionDiarizer {
  calls: Array<{ wavPath: string; signal?: AbortSignal }>
}

/** 假 diarizer：记录调用入参；行为由 over 注入（availability 默认就绪） */
function fakeDiarizer(
  over: {
    available?: boolean
    turns?: SpeakerTurn[]
    handler?: (wavPath: string) => Promise<SpeakerTurn[]>
  } = {}
): FakeDiarizer {
  const calls: FakeDiarizer['calls'] = []
  return {
    calls,
    availability() {
      return over.available === false
        ? { available: false, reason: 'diarization models missing' }
        : { available: true }
    },
    async diarize(wavPath, opts) {
      calls.push({ wavPath, signal: opts?.signal })
      if (over.handler !== undefined) return over.handler(wavPath)
      return over.turns ?? []
    }
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 事件收集器：emit 注入 + until 谓词等待 */
interface Collector {
  events: JobEvent[]
  emit: (event: JobEvent) => void
  until(predicate: (event: JobEvent) => boolean, label: string): Promise<JobEvent>
}

function collector(): Collector {
  const events: JobEvent[] = []
  const waiters: Array<() => void> = []
  function emit(event: JobEvent): void {
    events.push(event)
    for (const waiter of waiters.splice(0)) waiter()
  }
  function until(predicate: (event: JobEvent) => boolean, label: string): Promise<JobEvent> {
    const existing = events.find(predicate)
    if (existing) return Promise.resolve(existing)
    return new Promise<JobEvent>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${label}`)), 5000)
      const check = (): void => {
        const found = events.find(predicate)
        if (found !== undefined) {
          clearTimeout(timer)
          resolve(found)
        } else {
          waiters.push(check)
        }
      }
      waiters.push(check)
    })
  }
  return { events, emit, until }
}

interface Harness {
  base: string
  exportsDir: string
  tmpDir: string
  library: LibraryService
  collector: Collector
  create(
    providers: Partial<Record<EngineId, RecognitionProvider>>,
    extra?: Partial<RecognitionServiceDeps>
  ): RecognitionService
}

function harness(base: string): Harness {
  const exportsDir = join(base, 'exports')
  const tmpDir = join(base, 'cache', 'recognition')
  const library = createLibraryService(join(base, 'library'))
  const events = collector()
  let jobSeq = 0
  return {
    base,
    exportsDir,
    tmpDir,
    library,
    collector: events,
    create(providers, extra = {}) {
      return createRecognitionService({
        providers,
        library,
        exportsDir,
        tmpDir,
        ffmpegBin,
        emit: events.emit,
        jobIdGen: () => `job-${++jobSeq}`,
        ...extra
      })
    }
  }
}

/** 默认选项：关闭后处理开关，保持断言基线干净 */
function recognitionOptions(overrides: Partial<RecognitionOptions> = {}): RecognitionOptions {
  return {
    engine: 'whisper-base',
    language: 'en',
    backend: 'auto',
    diarize: false,
    timestamps: true,
    markUncertain: false,
    punctuation: false,
    normalizeText: false,
    outputs: ['txt'],
    ...overrides
  }
}

function ctx(): RecognizeContext {
  return { onProgress: () => undefined, signal: new AbortController().signal }
}

const sttDoc: TranscriptDoc = {
  version: 1,
  language: 'en',
  segments: [
    {
      text: 'Sine wave.',
      start: 0,
      end: 2,
      words: [
        { text: 'Sine', start: 0, end: 1, conf: 0.9 },
        { text: 'wave.', start: 1, end: 2, conf: 0.8 }
      ]
    }
  ]
}

const textDoc: TranscriptDoc = {
  version: 1,
  segments: [{ text: 'Imported line', start: 0, end: 0, words: [] }]
}

const ocrDoc: TranscriptDoc = {
  version: 1,
  segments: [{ text: 'OCR line', start: 0, end: 0, words: [] }]
}

let base: string
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'aurora-recognition-'))
})
afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

// ---------------------------------------------------------------- stt pipeline

describe.skipIf(!hasFfmpeg)('RecognitionService stt pipeline (real ffmpeg)', () => {
  it(
    '预处理 16k wav → 识别 → 后处理 → 入库 → 写出 → done，临时 wav 清理',
    async () => {
      const h = harness(base)
      const seenPaths: string[] = []
      const existedDuringRecognize: boolean[] = []
      const headers: string[] = []
      const stt = fakeProvider('whisper-base', 'Fake Whisper', async (input, context) => {
        seenPaths.push(input.path)
        existedDuringRecognize.push(existsSync(input.path))
        headers.push((await readFile(input.path)).subarray(0, 4).toString('latin1'))
        context.onProgress(0.5)
        return sttDoc
      })
      const svc = h.create({ 'whisper-base': stt })
      const { jobId } = await svc.enqueue({
        path: sineWav,
        options: recognitionOptions({ outputs: ['txt', 'json'] })
      })
      const done = await h.collector.until(
        (event) => event.jobId === jobId && event.phase === 'done',
        'done'
      )

      const wavPath = join(h.tmpDir, `${jobId}.wav`)
      expect(seenPaths).toEqual([wavPath])
      expect(existedDuringRecognize).toEqual([true])
      expect(headers).toEqual(['RIFF'])
      // provider 收到 language/timestamps 选项
      expect(stt.calls[0]!.opts).toEqual({ language: 'en', timestamps: true })

      const phases = h.collector.events
        .filter((event) => event.jobId === jobId)
        .map((event) => event.phase)
      expect(phases).toEqual([
        'preprocess',
        'preprocess',
        'recognize',
        'post',
        'post',
        'write',
        'write',
        'done'
      ])
      for (const event of h.collector.events) {
        expect(event.progress).toBeGreaterThanOrEqual(0)
        expect(event.progress).toBeLessThanOrEqual(1)
      }

      expect(done.record).toMatchObject({
        sourcePath: sineWav,
        sourceType: 'audio',
        engine: 'whisper-base',
        language: 'en',
        durationMs: 2000,
        status: 'ready',
        title: 'sine'
      })
      expect(done.isNewMaterial).toBe(true)
      expect(done.material?.id).toBe(done.record?.fingerprint)
      expect(done.outputs).toEqual([
        join(h.exportsDir, 'sine.txt'),
        join(h.exportsDir, 'sine.json')
      ])

      expect(await h.library.listRecords()).toHaveLength(1)
      // Plan 6 T5：写出路径随 registerResult 持久化到索引记录（删除记录时可连带清理）
      expect(done.record?.outputs).toEqual([
        join(h.exportsDir, 'sine.txt'),
        join(h.exportsDir, 'sine.json')
      ])
      expect((await h.library.listRecords())[0]!.outputs).toEqual([
        join(h.exportsDir, 'sine.txt'),
        join(h.exportsDir, 'sine.json')
      ])
      expect(await h.library.getTranscript(done.record!.id)).toEqual(sttDoc)
      expect(await readFile(join(h.exportsDir, 'sine.txt'), 'utf8')).toBe('Sine wave.\n')

      // 临时 wav 在 finally 中清理（done 事件先于 finally 的异步 rm 广播，需轮询等待落盘删除）
      await vi.waitFor(
        async () => {
          await expect(access(wavPath)).rejects.toThrow()
        },
        { timeout: 2000 }
      )
    },
    20000
  )

  it(
    '取消当前任务：error(canceled)、临时 wav 清理、队列单并发继续',
    async () => {
      const h = harness(base)
      const firstStarted = deferred<void>()
      let active = 0
      let maxActive = 0
      const stt = fakeProvider('whisper-base', 'Fake Whisper', async (input, context) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        try {
          if (input.path.endsWith('job-1.wav')) {
            firstStarted.resolve()
            await new Promise<void>((_resolve, reject) => {
              context.signal.addEventListener('abort', () => reject(new Error('canceled')), {
                once: true
              })
            })
          } else {
            await sleep(10)
          }
          return sttDoc
        } finally {
          active -= 1
        }
      })
      const svc = h.create({ 'whisper-base': stt })
      const first = await svc.enqueue({ path: sineWav, options: recognitionOptions() })
      await firstStarted.promise
      const second = await svc.enqueue({ path: sineWav, options: recognitionOptions() })

      svc.cancel(first.jobId)
      const errorEvent = await h.collector.until(
        (event) => event.jobId === first.jobId && event.phase === 'error',
        'error'
      )
      expect(errorEvent.error).toBe('canceled')

      const doneEvent = await h.collector.until(
        (event) => event.jobId === second.jobId && event.phase === 'done',
        'second done'
      )
      expect(doneEvent.record).toBeDefined()

      // 单并发：同一时刻只有一个任务在跑；第一个取消后第二个照常完成
      expect(maxActive).toBe(1)
      expect(stt.calls).toHaveLength(2)
      await expect(access(join(h.tmpDir, `${first.jobId}.wav`))).rejects.toThrow()
      expect(await h.library.listRecords()).toHaveLength(1)
    },
    20000
  )

  it(
    'sherpa 质量引擎（sensevoice）走 stt 管线：引擎 id 透传 provider 与入库',
    async () => {
      const h = harness(base)
      const sherpa = fakeProvider('sensevoice', 'Fake SenseVoice', async () => sttDoc)
      sherpa.approxTimeline = true
      const svc = h.create({ sensevoice: sherpa })
      const { jobId } = await svc.enqueue({
        path: sineWav,
        options: recognitionOptions({ engine: 'sensevoice', language: 'zh' })
      })
      const done = await h.collector.until(
        (event) => event.jobId === jobId && event.phase === 'done',
        'sherpa done'
      )
      expect(sherpa.calls).toHaveLength(1)
      expect(sherpa.calls[0]!.opts).toEqual({ language: 'zh', timestamps: true })
      expect(done.record?.engine).toBe('sensevoice')
      // engines() 把 provider 的 approxTimeline 标记并入状态
      expect(svc.engines().engines).toEqual([
        { id: 'sensevoice', label: 'Fake SenseVoice', available: true, approxTimeline: true }
      ])
    },
    20000
  )

  it(
    'sherpa worker 故障（sherpa-worker-failed）→ error 事件携带原始消息，不静默、不入库',
    async () => {
      const h = harness(base)
      const broken = fakeProvider('sensevoice', 'Broken SenseVoice', async () => {
        throw new Error('sherpa-worker-failed: worker exited (1)')
      })
      const svc = h.create({ sensevoice: broken })
      const { jobId } = await svc.enqueue({
        path: sineWav,
        options: recognitionOptions({ engine: 'sensevoice', language: 'zh' })
      })
      const errorEvent = await h.collector.until(
        (event) => event.jobId === jobId && event.phase === 'error',
        'worker failed error'
      )
      expect(errorEvent.error).toBe('sherpa-worker-failed: worker exited (1)')
      expect(await h.library.listRecords()).toHaveLength(0)
    },
    20000
  )
})

// ---------------------------------------------------------------- diarization

/** 两段文档：0..1 与 1..2（turns 在 1.2s 处换人） */
const twoSegmentDoc: TranscriptDoc = {
  version: 1,
  language: 'en',
  segments: [
    { text: 'first line', start: 0, end: 1, words: [] },
    { text: 'second line', start: 1, end: 2, words: [] }
  ]
}

const SPLIT_TURNS: SpeakerTurn[] = [
  { start: 0, end: 1.2, speaker: 0 },
  { start: 1.2, end: 2, speaker: 1 }
]

describe.skipIf(!hasFfmpeg)('RecognitionService diarization（Plan 6 T4）', () => {
  it(
    'diarize 开启且模型就绪：对预处理 wav 分离 → assignSpeakers 标注 1 起 speaker（后处理保留）',
    async () => {
      const h = harness(base)
      const diarizer = fakeDiarizer({ turns: SPLIT_TURNS })
      const svc = h.create(
        { 'whisper-base': fakeProvider('whisper-base', 'Fake Whisper', async () => twoSegmentDoc) },
        { diarizer }
      )
      const { jobId } = await svc.enqueue({
        path: sineWav,
        options: recognitionOptions({
          diarize: true,
          punctuation: true,
          normalizeText: true,
          outputs: ['srt', 'json']
        })
      })
      const done = await h.collector.until(
        (event) => event.jobId === jobId && event.phase === 'done',
        'diarization done'
      )
      // diarizer 收到的是 RecognitionService 预处理后的 16k wav（不是源 mp3/原文件）
      expect(diarizer.calls).toHaveLength(1)
      expect(diarizer.calls[0]!.wavPath).toBe(join(h.tmpDir, `${jobId}.wav`))
      expect(existsSync(diarizer.calls[0]!.wavPath)).toBe(true)

      // 3..6 与 turn0 重叠、其余按最大重叠 → 段 1 说话人 1、段 2 说话人 2
      expect(done.doc!.segments.map((segment) => segment.speaker)).toEqual([1, 2])
      // 后处理（标点/规范化）不丢 speaker
      expect(done.doc!.segments[0]!.text).toBe('First line.')
      expect(await h.library.getTranscript(done.record!.id)).toEqual(done.doc)

      const srt = parseSrt(await readFile(join(h.exportsDir, 'sine.srt'), 'utf8'))
      expect(srt.segments[0]!.text.startsWith('[说话人 1] ')).toBe(true)
      expect(srt.segments[1]!.text.startsWith('[说话人 2] ')).toBe(true)
      const exported = JSON.parse(await readFile(join(h.exportsDir, 'sine.json'), 'utf8')) as TranscriptDoc
      expect(exported.segments.map((segment) => segment.speaker)).toEqual([1, 2])
    },
    20000
  )

  it(
    'diarize 失败不失败任务：done 无 speaker、console.warn 记录原因',
    async () => {
      const h = harness(base)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        const diarizer = fakeDiarizer({
          handler: async () => {
            throw new Error('segmentation model crashed')
          }
        })
        const svc = h.create(
          { 'whisper-base': fakeProvider('whisper-base', 'Fake Whisper', async () => twoSegmentDoc) },
          { diarizer }
        )
        const { jobId } = await svc.enqueue({
          path: sineWav,
          options: recognitionOptions({ diarize: true, outputs: ['txt'] })
        })
        const done = await h.collector.until(
          (event) => event.jobId === jobId && event.phase === 'done',
          'done without speakers'
        )
        expect(done.doc!.segments.every((segment) => segment.speaker === undefined)).toBe(true)
        expect(done.record).toBeDefined()
        expect(warn).toHaveBeenCalled()
        expect(String(warn.mock.calls.at(-1)?.[0])).toContain('segmentation model crashed')
      } finally {
        warn.mockRestore()
      }
    },
    20000
  )

  it(
    '选项关闭 / 模型不可用 / 非 stt 输入：diarizer 不被调用',
    async () => {
      // 1) options.diarize=false
      {
        const h = harness(base)
        const diarizer = fakeDiarizer({ turns: SPLIT_TURNS })
        const svc = h.create(
          { 'whisper-base': fakeProvider('whisper-base', 'Fake Whisper', async () => sttDoc) },
          { diarizer }
        )
        const { jobId } = await svc.enqueue({
          path: sineWav,
          options: recognitionOptions({ diarize: false })
        })
        await h.collector.until((event) => event.jobId === jobId && event.phase === 'done', 'done')
        expect(diarizer.calls).toHaveLength(0)
      }
      // 2) 模型不就绪
      {
        const h = harness(base)
        const diarizer = fakeDiarizer({ available: false })
        const svc = h.create(
          { 'whisper-base': fakeProvider('whisper-base', 'Fake Whisper', async () => sttDoc) },
          { diarizer }
        )
        const { jobId } = await svc.enqueue({
          path: sineWav,
          options: recognitionOptions({ diarize: true })
        })
        const done = await h.collector.until(
          (event) => event.jobId === jobId && event.phase === 'done',
          'done unavailable'
        )
        expect(diarizer.calls).toHaveLength(0)
        expect(done.doc!.segments[0]!.speaker).toBeUndefined()
      }
      // 3) 非 stt（文本导入）即使 diarize=true 也不调用
      {
        const h = harness(base)
        const diarizer = fakeDiarizer({ turns: SPLIT_TURNS })
        const txt = join(base, 'note.txt')
        await writeFile(txt, 'hello\n', 'utf8')
        const svc = h.create({ text: createTextProvider() }, { diarizer })
        const { jobId } = await svc.enqueue({
          path: txt,
          options: recognitionOptions({ engine: 'text', backend: 'text', diarize: true })
        })
        await h.collector.until((event) => event.jobId === jobId && event.phase === 'done', 'text done')
        expect(diarizer.calls).toHaveLength(0)
      }
    },
    20000
  )
})

// ---------------------------------------------------------------- queue semantics

describe('RecognitionService queue', () => {
  it('取消排队中的任务：立即 error(canceled)，不发车、不影响前序', async () => {
    const h = harness(base)
    const firstStarted = deferred<void>()
    const gate = deferred<void>()
    const text = fakeProvider('text', 'Fake Text', async () => {
      firstStarted.resolve()
      await gate.promise
      return textDoc
    })
    const svc = h.create({ text })
    const file = join(base, 'notes.txt')
    await writeFile(file, 'hello\n', 'utf8')
    const first = await svc.enqueue({ path: file, options: recognitionOptions({ engine: 'text' }) })
    await firstStarted.promise
    const second = await svc.enqueue({ path: file, options: recognitionOptions({ engine: 'text' }) })
    svc.cancel(second.jobId)

    const errorEvent = await h.collector.until(
      (event) => event.jobId === second.jobId && event.phase === 'error',
      'queued cancel'
    )
    expect(errorEvent.error).toBe('canceled')
    expect(text.calls).toHaveLength(1)

    gate.resolve()
    await h.collector.until((event) => event.jobId === first.jobId && event.phase === 'done', 'first done')
  })

  it('subscribe 收到同一事件流，退订后不再接收', async () => {
    const h = harness(base)
    const text = fakeProvider('text', 'Fake Text', async () => textDoc)
    const svc = h.create({ text })
    const file = join(base, 'notes.txt')
    await writeFile(file, 'hello\n', 'utf8')

    const seen: JobEvent[] = []
    const unsubscribe = svc.subscribe((event) => seen.push(event))
    const first = await svc.enqueue({ path: file, options: recognitionOptions({ engine: 'text' }) })
    await h.collector.until((event) => event.jobId === first.jobId && event.phase === 'done', 'done')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.at(-1)!.phase).toBe('done')

    unsubscribe()
    const count = seen.length
    const second = await svc.enqueue({ path: file, options: recognitionOptions({ engine: 'text' }) })
    await h.collector.until((event) => event.jobId === second.jobId && event.phase === 'done', 'done2')
    expect(seen).toHaveLength(count)
  })
})

// ---------------------------------------------------------------- backend resolution

describe('backend resolution', () => {
  it('扩展名映射音频/视频→stt、图片→ocr、文本→text；显式覆盖优先', () => {
    expect(resolveRecognitionBackend('a.mp3', 'auto')).toBe('stt')
    expect(resolveRecognitionBackend('a.wav', 'auto')).toBe('stt')
    expect(resolveRecognitionBackend('a.flac', 'auto')).toBe('stt')
    expect(resolveRecognitionBackend('a.mp4', 'auto')).toBe('stt')
    expect(resolveRecognitionBackend('a.webm', 'auto')).toBe('stt')
    expect(resolveRecognitionBackend('a.png', 'auto')).toBe('ocr')
    expect(resolveRecognitionBackend('a.JPG', 'auto')).toBe('ocr')
    expect(resolveRecognitionBackend('a.jpeg', 'auto')).toBe('ocr')
    expect(resolveRecognitionBackend('a.webp', 'auto')).toBe('ocr')
    expect(resolveRecognitionBackend('a.bmp', 'auto')).toBe('ocr')
    expect(resolveRecognitionBackend('a.tiff', 'auto')).toBe('ocr')
    expect(resolveRecognitionBackend('a.txt', 'auto')).toBe('text')
    expect(resolveRecognitionBackend('a.md', 'auto')).toBe('text')
    expect(resolveRecognitionBackend('a.json', 'auto')).toBe('text')
    expect(resolveRecognitionBackend('a.srt', 'auto')).toBe('text')
    expect(resolveRecognitionBackend('a.vtt', 'auto')).toBe('text')
    expect(resolveRecognitionBackend('a.docx', 'auto')).toBeNull()
    // 显式 backend 覆盖扩展名
    expect(resolveRecognitionBackend('a.txt', 'stt')).toBe('stt')
    expect(resolveRecognitionBackend('a.wav', 'text')).toBe('text')
    expect(resolveRecognitionBackend('a.wav', 'ocr')).toBe('ocr')
  })

  it('txt 走 text provider、png 走 ocr provider 并入库', async () => {
    const h = harness(base)
    const text = fakeProvider('text', 'Fake Text', async () => textDoc)
    const ocr = fakeProvider('ocr', 'Fake OCR', async () => ocrDoc)
    const stt = fakeProvider('whisper-base', 'Fake Whisper', async () => sttDoc)
    const svc = h.create({ text, ocr, 'whisper-base': stt })

    const txt = join(base, 'lesson.txt')
    await writeFile(txt, 'ignored by fake\n', 'utf8')
    const first = await svc.enqueue({
      path: txt,
      options: recognitionOptions({ engine: 'text', outputs: [] })
    })
    const firstDone = await h.collector.until(
      (event) => event.jobId === first.jobId && event.phase === 'done',
      'txt done'
    )

    const png = join(base, 'page.png')
    await writeFile(png, 'fake png bytes', 'utf8')
    const second = await svc.enqueue({
      path: png,
      options: recognitionOptions({ engine: 'ocr', outputs: [] })
    })
    const secondDone = await h.collector.until(
      (event) => event.jobId === second.jobId && event.phase === 'done',
      'png done'
    )

    expect(text.calls[0]!.input.kind).toBe('text')
    expect(ocr.calls[0]!.input.kind).toBe('image')
    expect(stt.calls).toHaveLength(0)
    expect(firstDone.outputs).toEqual([])
    expect(String(firstDone.record!.sourceType)).toBe('text')
    expect(String(secondDone.record!.sourceType)).toBe('image')
    expect(secondDone.record!.durationMs).toBe(0)
    expect((await h.library.listRecords()).map((record) => record.sourceType)).toEqual([
      'text',
      'image'
    ])
  })

  it('engine 不支持输入类型 → error engine cannot handle this input', async () => {
    const h = harness(base)
    const text = fakeProvider('text', 'Fake Text', async () => textDoc)
    const stt = fakeProvider('whisper-base', 'Fake Whisper', async () => sttDoc)
    const ocr = fakeProvider('ocr', 'Fake OCR', async () => ocrDoc)
    const svc = h.create({ text, ocr, 'whisper-base': stt })

    const txt = join(base, 'lesson.txt')
    await writeFile(txt, 'hello\n', 'utf8')
    const mismatch = await svc.enqueue({ path: txt, options: recognitionOptions() })
    const errorEvent = await h.collector.until(
      (event) => event.jobId === mismatch.jobId && event.phase === 'error',
      'mismatch error'
    )
    expect(errorEvent.error).toBe('engine cannot handle this input')

    const png = join(base, 'page.png')
    await writeFile(png, 'png', 'utf8')
    const mismatch2 = await svc.enqueue({
      path: png,
      options: recognitionOptions({ engine: 'text' })
    })
    const errorEvent2 = await h.collector.until(
      (event) => event.jobId === mismatch2.jobId && event.phase === 'error',
      'mismatch2 error'
    )
    expect(errorEvent2.error).toBe('engine cannot handle this input')

    // provider 均未被调用，也未入库
    expect(text.calls).toHaveLength(0)
    expect(stt.calls).toHaveLength(0)
    expect(ocr.calls).toHaveLength(0)
    expect(await h.library.listRecords()).toEqual([])
  })

  it('未知扩展名（auto）→ error unsupported input type', async () => {
    const h = harness(base)
    const svc = h.create({})
    const file = join(base, 'archive.zip')
    await writeFile(file, 'zip', 'utf8')
    const { jobId } = await svc.enqueue({ path: file, options: recognitionOptions() })
    const errorEvent = await h.collector.until(
      (event) => event.jobId === jobId && event.phase === 'error',
      'unsupported'
    )
    expect(errorEvent.error).toBe('unsupported input type')
  })

  it('engine 未注册 → error engine not available', async () => {
    const h = harness(base)
    const svc = h.create({ 'whisper-base': fakeProvider('whisper-base', 'Fake', async () => sttDoc) })
    const file = join(base, 'clip.wav')
    await writeFile(file, 'not really wav', 'utf8')
    const { jobId } = await svc.enqueue({
      path: file,
      options: recognitionOptions({ engine: 'whisper-small' })
    })
    const errorEvent = await h.collector.until(
      (event) => event.jobId === jobId && event.phase === 'error',
      'engine missing'
    )
    expect(errorEvent.error).toBe('engine not available: whisper-small')
  })
})

// ---------------------------------------------------------------- post processing

describe('post processing pipeline', () => {
  it('punctuation → normalizeText → markUncertain：顺序正确且 uncertain 持久化', async () => {
    const h = harness(base)
    const doc: TranscriptDoc = {
      version: 1,
      segments: [
        {
          text: 'hｅｌｌｏ　ｗｏｒｌｄ',
          start: 0,
          end: 1,
          words: [
            { text: 'ｈｅｌｌｏ', start: 0, end: 0.4, conf: 0.3 },
            { text: 'ｗｏｒｌｄ', start: 0.4, end: 1, conf: 0.9 }
          ]
        }
      ]
    }
    const text = fakeProvider('text', 'Fake Text', async () => doc)
    const svc = h.create({ text })
    const file = join(base, 'normalize.txt')
    await writeFile(file, 'body\n', 'utf8')
    const { jobId } = await svc.enqueue({
      path: file,
      options: recognitionOptions({
        engine: 'text',
        punctuation: true,
        normalizeText: true,
        markUncertain: true,
        outputs: ['json']
      })
    })
    const done = await h.collector.until(
      (event) => event.jobId === jobId && event.phase === 'done',
      'done'
    )
    const stored = await h.library.getTranscript(done.record!.id)
    const segment = stored!.segments[0]!
    // 标点先于规范化：首字母（半角 h）先大写，全角字符随后折半
    expect(segment.text).toBe('Hello world.')
    // 词级不确定标记持久化（parseJson 保留 uncertain）
    expect(segment.words[0]).toMatchObject({ text: 'ｈｅｌｌｏ', uncertain: true })
    expect(segment.words[1]!.uncertain).toBeUndefined()
    expect(segment.words[1]!.text).toBe('ｗｏｒｌｄ.')

    const jsonFile = join(h.exportsDir, 'normalize.json')
    const exported = JSON.parse(await readFile(jsonFile, 'utf8')) as TranscriptDoc
    expect(exported.segments[0]!.text).toBe('Hello world.')
    expect(exported.segments[0]!.words[0]!.uncertain).toBe(true)
  })
})

// ---------------------------------------------------------------- wordSplit (issue #8)

describe('wordSplit post-split (service level)', () => {
  const twoSegmentDoc: TranscriptDoc = {
    version: 1,
    language: 'en',
    segments: [
      {
        text: 'Hello world',
        start: 0,
        end: 2,
        words: [
          { text: 'Hello', start: 0, end: 1, conf: 0.9 },
          { text: 'world', start: 1, end: 2, conf: 0.8 }
        ]
      },
      {
        text: '你好',
        start: 2,
        end: 4,
        words: [
          { text: '你', start: 2, end: 3 },
          { text: '好', start: 3, end: 4 }
        ]
      }
    ]
  }

  async function runWith(wordSplit: boolean | undefined, doc: TranscriptDoc) {
    const h = harness(base)
    const text = fakeProvider('text', 'Fake Text', async () => doc)
    const svc = h.create({ text })
    const file = join(base, 'word-split.txt')
    await writeFile(file, 'body\n', 'utf8')
    const { jobId } = await svc.enqueue({
      path: file,
      options: recognitionOptions({ engine: 'text', wordSplit, outputs: ['json'] })
    })
    const done = await h.collector.until(
      (event) => event.jobId === jobId && event.phase === 'done',
      'wordSplit done'
    )
    return { h, done }
  }

  it('wordSplit=true → 每词一段（事件 doc 展平），wordCount 与切分前一致', async () => {
    // 基线：不切分时的词数（4）
    const baseline = await runWith(undefined, twoSegmentDoc)
    expect(baseline.done.record!.wordCount).toBe(4)

    const { h, done } = await runWith(true, twoSegmentDoc)
    expect(done.record!.wordCount).toBe(4)
    expect(done.doc!.segments.map((segment) => segment.text)).toEqual([
      'Hello',
      'world',
      '你',
      '好'
    ])
    expect(done.doc!.segments.every((segment) => segment.words.length === 1)).toBe(true)
    expect(done.doc!.segments.map((segment) => [segment.start, segment.end])).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4]
    ])
    // 落库与导出均为切分后的正文
    expect(await h.library.getTranscript(done.record!.id)).toEqual(done.doc)
    const exported = JSON.parse(
      await readFile(join(h.exportsDir, 'word-split.json'), 'utf8')
    ) as TranscriptDoc
    expect(exported.segments).toHaveLength(4)
  })

  it('punctuation+normalizeText+markUncertain 全开 + wordSplit=true：句末标点先落自然句末词再随拆词保留（顺序锁定）', async () => {
    const h = harness(base)
    const doc: TranscriptDoc = {
      version: 1,
      segments: [
        {
          text: 'hｅｌｌｏ　ｗｏｒｌｄ',
          start: 0,
          end: 1,
          words: [
            { text: 'ｈｅｌｌｏ', start: 0, end: 0.4, conf: 0.3 },
            { text: 'ｗｏｒｌｄ', start: 0.4, end: 1, conf: 0.9 }
          ]
        }
      ]
    }
    const text = fakeProvider('text', 'Fake Text', async () => doc)
    const svc = h.create({ text })
    const file = join(base, 'full-pipeline.txt')
    await writeFile(file, 'body\n', 'utf8')
    const { jobId } = await svc.enqueue({
      path: file,
      options: recognitionOptions({
        engine: 'text',
        punctuation: true,
        normalizeText: true,
        markUncertain: true,
        wordSplit: true,
        outputs: ['json']
      })
    })
    const done = await h.collector.until(
      (event) => event.jobId === jobId && event.phase === 'done',
      'full pipeline done'
    )
    // 后处理顺序 punctuation → normalize → uncertain → wordSplit：标点在自然句上补，
    // 因此只有自然句末词带句末标点（拆词后即最后一段），而不是每个词都带；
    // 全角词文本由 normalizeText 只折段文本（words 原样，既有 Ruling），故保留全角形态。
    const texts = done.doc!.segments.map((segment) => segment.text)
    expect(texts).toEqual(['ｈｅｌｌｏ', 'ｗｏｒｌｄ.'])
    expect(done.doc!.segments.every((segment) => segment.words.length === 1)).toBe(true)
    expect(done.doc!.segments[0]!.words[0]!.uncertain).toBe(true)
    expect(done.doc!.segments[1]!.words[0]!.uncertain).toBeUndefined()
    expect(done.record!.wordCount).toBe(2)

    // 入库与 json 导出均为拆词后的正文（uncertain/句末标点保留）
    const stored = await h.library.getTranscript(done.record!.id)
    expect(stored!.segments.map((segment) => segment.text)).toEqual(['ｈｅｌｌｏ', 'ｗｏｒｌｄ.'])
    expect(stored!.segments[0]!.words[0]!.uncertain).toBe(true)
    const exported = JSON.parse(
      await readFile(join(h.exportsDir, 'full-pipeline.json'), 'utf8')
    ) as TranscriptDoc
    expect(exported.segments.map((segment) => segment.text)).toEqual(['ｈｅｌｌｏ', 'ｗｏｒｌｄ.'])
    expect(done.record!.outputs).toEqual([join(h.exportsDir, 'full-pipeline.json')])
  })

  it('wordSplit=false / 缺省 → 自然句段原样保留', async () => {
    for (const flag of [false, undefined]) {
      const { done } = await runWith(flag, twoSegmentDoc)
      expect(done.doc!.segments.map((segment) => segment.text)).toEqual([
        'Hello world',
        '你好'
      ])
      expect(done.record!.wordCount).toBe(4)
    }
  })
})

// ---------------------------------------------------------------- engines

describe('engines', () => {
  it('汇总 provider 可用性：OCR 缺 traineddata 时带原因', () => {
    const h = harness(base)
    const svc = h.create({
      'whisper-base': fakeProvider('whisper-base', 'Fake Whisper', async () => sttDoc),
      text: createTextProvider(),
      ocr: createOcrProvider({ tessdataDir: join(base, 'tessdata-none') })
    })
    const { engines } = svc.engines()
    expect(engines.map((engine) => engine.id)).toEqual(['whisper-base', 'text', 'ocr'])
    expect(engines[0]).toEqual({ id: 'whisper-base', label: 'Fake Whisper', available: true })
    expect(engines[1]).toEqual({ id: 'text', label: 'Text import', available: true })
    expect(engines[2]!.available).toBe(false)
    expect(engines[2]!.reason).toContain('eng.traineddata')
  })

  it('diarization 可用性随 engines payload 下发：未注入 diarizer → false + reason', () => {
    const h = harness(base)
    const svc = h.create({ 'whisper-base': fakeProvider('whisper-base', 'Fake Whisper', async () => sttDoc) })
    expect(svc.engines().diarization).toEqual({
      available: false,
      reason: 'speaker diarization is not configured'
    })
  })

  it('diarization 可用性随 engines payload 下发：diarizer.availability 直通', () => {
    const h = harness(base)
    const svc = h.create(
      { 'whisper-base': fakeProvider('whisper-base', 'Fake Whisper', async () => sttDoc) },
      { diarizer: fakeDiarizer({ available: true }) }
    )
    expect(svc.engines().diarization).toEqual({ available: true })
  })
})

// ---------------------------------------------------------------- text provider

describe('text provider', () => {
  it('txt/md 按行成段（零时长、无词）；srt/vtt 解析并内插词；json 严格校验', async () => {
    const provider = createTextProvider()
    const txt = join(base, 'lesson.txt')
    await writeFile(txt, '\n First line \n\n  Second line  \n', 'utf8')
    const txtDocResult = await provider.recognize({ kind: 'text', path: txt }, ctx())
    expect(txtDocResult.segments.map((segment) => segment.text)).toEqual([
      'First line',
      'Second line'
    ])
    expect(txtDocResult.segments[0]).toMatchObject({ start: 0, end: 0, words: [] })

    const md = join(base, 'notes.md')
    await writeFile(md, '# Title\nbody text\n', 'utf8')
    const mdDoc = await provider.recognize({ kind: 'text', path: md }, ctx())
    expect(mdDoc.segments.map((segment) => segment.text)).toEqual(['# Title', 'body text'])

    const srt = join(base, 'subs.srt')
    await writeFile(srt, '1\n00:00:01,000 --> 00:00:03,000\nHello world\n', 'utf8')
    const srtDoc = await provider.recognize({ kind: 'text', path: srt }, ctx())
    expect(srtDoc.segments[0]).toMatchObject({ text: 'Hello world', start: 1, end: 3 })
    expect(srtDoc.segments[0]!.words.length).toBeGreaterThan(0)
    expect(srtDoc.segments[0]!.words[0]!.start).toBe(1)

    const vtt = join(base, 'subs.vtt')
    await writeFile(vtt, 'WEBVTT\n\n00:01.000 --> 00:02.000\nHi there\n', 'utf8')
    const vttDoc = await provider.recognize({ kind: 'text', path: vtt }, ctx())
    expect(vttDoc.segments[0]!.words.length).toBeGreaterThan(0)

    const json = join(base, 'doc.json')
    await writeFile(
      json,
      JSON.stringify({ version: 1, segments: [{ text: 'a', start: 0, end: 1, words: [] }] }),
      'utf8'
    )
    const jsonDoc = await provider.recognize({ kind: 'text', path: json }, ctx())
    expect(jsonDoc.segments[0]!.text).toBe('a')
  })

  it('不支持的后缀与错误 JSON 抛错；supports 拒绝非 text 引擎', async () => {
    const provider = createTextProvider()
    const pdf = join(base, 'doc.pdf')
    await writeFile(pdf, 'x', 'utf8')
    await expect(provider.recognize({ kind: 'text', path: pdf }, ctx())).rejects.toThrow(
      'unsupported text format'
    )
    const badJson = join(base, 'bad.json')
    await writeFile(badJson, '{"version":2}', 'utf8')
    await expect(provider.recognize({ kind: 'text', path: badJson }, ctx())).rejects.toThrow(
      'invalid transcript json'
    )
    const check = provider.supports(recognitionOptions())
    expect(check.ok).toBe(false)
    expect(provider.supports(recognitionOptions({ engine: 'text' })).ok).toBe(true)
  })
})

// ---------------------------------------------------------------- text end to end

describe('text backend end to end', () => {
  it('真实 text provider：行段落入库、零时长、txt/json 输出', async () => {
    const h = harness(base)
    const svc = h.create({ text: createTextProvider() })
    const file = join(base, 'lesson.txt')
    await writeFile(file, 'First line\n\nSecond line\n', 'utf8')
    const { jobId } = await svc.enqueue({
      path: file,
      options: recognitionOptions({ engine: 'text', outputs: ['txt', 'json'] })
    })
    const done = await h.collector.until(
      (event) => event.jobId === jobId && event.phase === 'done',
      'done'
    )
    expect(done.record).toMatchObject({
      sourcePath: file,
      sourceType: 'text',
      engine: 'text',
      language: 'en',
      durationMs: 0,
      title: 'lesson'
    })
    expect(done.outputs).toEqual([
      join(h.exportsDir, 'lesson.txt'),
      join(h.exportsDir, 'lesson.json')
    ])
    expect(await readFile(join(h.exportsDir, 'lesson.txt'), 'utf8')).toBe(
      'First line\n\nSecond line\n'
    )
    const stored = await h.library.getTranscript(done.record!.id)
    expect(stored!.segments.map((segment) => segment.text)).toEqual(['First line', 'Second line'])
    expect(stored!.segments[0]).toMatchObject({ start: 0, end: 0, words: [] })
  })
})

// ---------------------------------------------------------------- ocr provider

describe('ocr provider', () => {
  it('traineddata 缺失 → supports 拒绝并说明原因', () => {
    const tessdataDir = join(base, 'tessdata-empty')
    const provider = createOcrProvider({ tessdataDir })
    const check = provider.supports(recognitionOptions({ engine: 'ocr' }))
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.reason).toContain('eng.traineddata')
    expect(missingOcrLanguages(tessdataDir)).toEqual(['eng.traineddata', 'chi_sim.traineddata'])
    expect(provider.supports(recognitionOptions()).ok).toBe(false)
  })

  it('traineddata 齐备 → supports 通过（无需真实 worker）', async () => {
    const tessdataDir = join(base, 'tessdata')
    await mkdir(tessdataDir, { recursive: true })
    await writeFile(join(tessdataDir, 'eng.traineddata'), 'x')
    await writeFile(join(tessdataDir, 'chi_sim.traineddata'), 'x')
    const provider = createOcrProvider({
      tessdataDir,
      createWorker: async () => ({ recognize: async () => ({ data: { text: '' } }) })
    })
    expect(provider.supports(recognitionOptions({ engine: 'ocr' }))).toEqual({ ok: true })
    expect(missingOcrLanguages(tessdataDir)).toEqual([])
  })

  it('按段落行产出零时长段；blocks 缺失回退 text 行', async () => {
    const tessdataDir = join(base, 'tessdata')
    await mkdir(tessdataDir, { recursive: true })
    await writeFile(join(tessdataDir, 'eng.traineddata'), 'x')
    await writeFile(join(tessdataDir, 'chi_sim.traineddata'), 'x')

    const pages: OcrPageLike[] = [
      {
        text: 'ignored when blocks exist',
        blocks: [
          {
            paragraphs: [
              { text: 'line one\nline two' },
              { text: '  line three  ' },
              { text: '   ' }
            ]
          }
        ]
      },
      { text: 'fallback one\n\nfallback two\n', blocks: null }
    ]
    let call = 0
    const provider = createOcrProvider({
      tessdataDir,
      createWorker: async () => ({
        recognize: async () => ({ data: pages[call++] ?? { text: '' } })
      })
    })
    const image = join(base, 'page.png')
    await writeFile(image, 'png', 'utf8')

    const first = await provider.recognize({ kind: 'image', path: image }, ctx())
    expect(first.segments.map((segment) => segment.text)).toEqual([
      'line one',
      'line two',
      'line three'
    ])
    expect(first.segments[0]).toMatchObject({ start: 0, end: 0, words: [] })

    const second = await provider.recognize({ kind: 'image', path: image }, ctx())
    expect(second.segments.map((segment) => segment.text)).toEqual([
      'fallback one',
      'fallback two'
    ])
  })

  it('已中止的 signal 直接 canceled；非 image 输入抛错', async () => {
    const tessdataDir = join(base, 'tessdata')
    let created = 0
    const provider = createOcrProvider({
      tessdataDir,
      createWorker: async () => {
        created += 1
        return { recognize: async () => ({ data: { text: 'x' } }) }
      }
    })
    const controller = new AbortController()
    controller.abort()
    await expect(
      provider.recognize(
        { kind: 'image', path: 'x.png' },
        { onProgress: () => undefined, signal: controller.signal }
      )
    ).rejects.toThrow('canceled')
    expect(created).toBe(0)
    await expect(
      provider.recognize({ kind: 'text', path: 'x.txt' }, ctx())
    ).rejects.toThrow('only supports image input')
  })
})

// ---------------------------------------------------------------- write-phase cancel

describe('RecognitionService write phase', () => {
  it('哈希进行中取消：哈希完成后中止于入库前，terminal error 为 canceled 且未注册记录', async () => {
    const h = harness(base)
    const text = fakeProvider('text', 'Fake Text', async () => textDoc)
    const hashStarted = deferred<void>()
    const hashGate = deferred<string>()
    const registerSpy = vi.spyOn(h.library, 'registerResult')
    const svc = h.create(
      { text },
      {
        // 可挂起的哈希注入：模拟不可中断的写阶段哈希
        hashFile: async () => {
          hashStarted.resolve()
          return hashGate.promise
        }
      }
    )
    const file = join(base, 'notes.txt')
    await writeFile(file, 'hello\n', 'utf8')
    const { jobId } = await svc.enqueue({
      path: file,
      options: recognitionOptions({ engine: 'text', outputs: ['txt'] })
    })

    await hashStarted.promise
    svc.cancel(jobId)
    hashGate.resolve('a'.repeat(64))

    const errorEvent = await h.collector.until(
      (event) => event.jobId === jobId && event.phase === 'error',
      'write-phase cancel'
    )
    expect(errorEvent.error).toBe('canceled')
    expect(registerSpy).not.toHaveBeenCalled()
    expect(
      h.collector.events.some((event) => event.jobId === jobId && event.phase === 'done')
    ).toBe(false)
    expect(await h.library.listRecords()).toEqual([])
    // 未注册即未写出：导出目录无产物
    await expect(access(join(h.exportsDir, 'notes.txt'))).rejects.toThrow()
  })
})
