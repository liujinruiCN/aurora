import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { TranscriptDoc } from '../src/shared/transcript'
import {
  createSherpaAsrProvider,
  defaultSherpaAsrWorkerPath,
  SHERPA_ASR_WORKER_FILE,
  SHERPA_WORKER_FAILED,
  type SherpaAsrWorkerHandle
} from '../src/main/services/providers/sherpa-asr'
import { parseWav16Mono, WAV_FORMAT_ERROR } from '../src/main/services/providers/wav16.mjs'
import { buildSherpaAsrConfig } from '../src/main/services/providers/sherpa-asr-worker.mjs'

/**
 * sherpa ASR worker 协议单测（Plan 5 T5，R7）：
 * - `wav16.mjs`：worker 与单测共享的严格 mono16 解析（decode 已移入 worker，
 *   解析器以 .mjs 共享给 worker 相对 import 与单测直接 import 生产代码）；
 * - `sherpa-asr-worker.mjs` 的 `buildSherpaAsrConfig`：识别器配置已随 decode
 *   移入 worker，单测直接 import worker 模块断言形状；
 * - FakeWorker 冒充 worker_threads，验证 init/ready、recognize/result、error、
 *   超时、崩退（exit）、「崩退后下一次调用尝试一次重启、重启失败即抛」、
 *   engine config（语言）变化重启、以及 abort 语义。
 */

// ------------------------------------------------------------------ helpers

const tempDirs: string[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterAll(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

/** 造一份最小的 sherpa ASR 模型目录（激活/加载判定只看文件存在性） */
async function makeAsrModelDir(
  modelsDir: string,
  engine: 'sensevoice' | 'paraformer-zh' = 'sensevoice'
): Promise<string> {
  const dir = join(modelsDir, engine)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'model.int8.onnx'), 'onnx', 'utf8')
  await writeFile(join(dir, 'tokens.txt'), 'tokens', 'utf8')
  return dir
}

interface WavSpec {
  audioFormat?: number
  channels?: number
  sampleRate?: number
  bitsPerSample?: number
  data: Buffer
}

/** 手写 RIFF/WAVE 头（测试可构造 stereo / float 等非法组合） */
function buildWav(spec: WavSpec): Buffer {
  const audioFormat = spec.audioFormat ?? 1
  const channels = spec.channels ?? 1
  const sampleRate = spec.sampleRate ?? 16000
  const bitsPerSample = spec.bitsPerSample ?? 16
  const blockAlign = (channels * bitsPerSample) / 8
  const buf = Buffer.alloc(44 + spec.data.length)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + spec.data.length, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(audioFormat, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * blockAlign, 28)
  buf.writeUInt16LE(blockAlign, 32)
  buf.writeUInt16LE(bitsPerSample, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(spec.data.length, 40)
  spec.data.copy(buf, 44)
  return buf
}

/** 单声道 16-bit PCM 采样（-1..1）→ Buffer */
function pcm16(samples: number[]): Buffer {
  const buf = Buffer.alloc(samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i] ?? 0)) * 32767), i * 2)
  }
  return buf
}

type Listener = (...args: unknown[]) => void

/** 假 worker：记录下行消息，测试侧手动注入上行事件 */
class FakeWorker implements SherpaAsrWorkerHandle {
  readonly sent: Array<Record<string, unknown>> = []
  terminated = false
  private readonly listeners = new Map<string, Listener[]>()

  constructor(readonly path: string) {}

  on(event: string, listener: Listener): this {
    const list = this.listeners.get(event) ?? []
    list.push(listener)
    this.listeners.set(event, list)
    return this
  }

  postMessage(message: unknown): void {
    this.sent.push(message as Record<string, unknown>)
  }

  terminate(): Promise<number> {
    this.terminated = true
    return Promise.resolve(0)
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }

  /** 模拟 worker → 主线程消息 */
  receive(message: unknown): void {
    this.emit('message', message)
  }

  /** 模拟 worker 异常退出 */
  exit(code = 1): void {
    this.emit('exit', code)
  }

  sentOf(type: string): Array<Record<string, unknown>> {
    return this.sent.filter((message) => message['type'] === type)
  }
}

interface Driver {
  workers: FakeWorker[]
  factory: (path: string) => SherpaAsrWorkerHandle
  last(): FakeWorker
}

function fakeDriver(): Driver {
  const workers: FakeWorker[] = []
  return {
    workers,
    factory: (path: string): SherpaAsrWorkerHandle => {
      const worker = new FakeWorker(path)
      workers.push(worker)
      return worker
    },
    last: (): FakeWorker => {
      const worker = workers[workers.length - 1]
      if (worker === undefined) throw new Error('no fake worker spawned yet')
      return worker
    }
  }
}

/** 轮询等待条件成立（worker 创建经微任务链异步发生） */
async function until(cond: () => boolean, label = 'condition'): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (cond()) return
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  throw new Error(`timed out waiting for ${label}`)
}

function ctxOf(signal?: AbortSignal): {
  onProgress: (progress: number) => void
  signal: AbortSignal
} {
  return { onProgress: () => undefined, signal: signal ?? new AbortController().signal }
}

interface ProviderOverrides {
  modelsDir: string
  driver: Driver
  timeoutMs?: number
}

function providerWith(overrides: ProviderOverrides) {
  return createSherpaAsrProvider({
    engineId: 'sensevoice',
    modelsDir: overrides.modelsDir,
    workerFactory: overrides.driver.factory,
    workerPath: 'fake-sherpa-asr-worker.mjs',
    ...(overrides.timeoutMs === undefined ? {} : { timeoutMs: overrides.timeoutMs })
  })
}

const mediaInput = { kind: 'media', path: '/virtual/tone-1s.wav' } as const

// ------------------------------------------------------ wav16（worker 共享）

describe('parseWav16Mono（wav16.mjs，worker 与单测共享）', () => {
  it('解析单声道 16-bit PCM：采样与时长正确', () => {
    const parsed = parseWav16Mono(buildWav({ data: pcm16([0, 0.5, -0.5, 1]) }))
    expect(parsed.sampleRate).toBe(16000)
    expect(parsed.samples.length).toBe(4)
    expect(parsed.samples[0]).toBe(0)
    expect(parsed.samples[1]).toBeCloseTo(0.5, 3)
    expect(parsed.samples[2]).toBeCloseTo(-0.5, 3)
    expect(parsed.samples[3]).toBeCloseTo(1, 3)
    expect(parsed.durationSeconds).toBeCloseTo(4 / 16000, 6)
  })

  it('立体声 → 明确错误（must be mono）', () => {
    const stereo = buildWav({ channels: 2, data: pcm16([0, 0, 0, 0]) })
    expect(() => parseWav16Mono(stereo)).toThrow(/must be mono \(got 2 channels\)/)
  })

  it('IEEE float wav → 明确错误（got IEEE float）', () => {
    const floatWav = buildWav({ audioFormat: 3, bitsPerSample: 32, data: Buffer.alloc(8) })
    expect(() => parseWav16Mono(floatWav)).toThrow(/must be PCM 16-bit \(got IEEE float\)/)
  })

  it('24-bit PCM → 明确错误（got 24-bit）', () => {
    const wav24 = buildWav({ bitsPerSample: 24, data: Buffer.alloc(6) })
    expect(() => parseWav16Mono(wav24)).toThrow(/must be PCM 16-bit \(got 24-bit\)/)
  })

  it('非 RIFF / 缺 data chunk → 带前缀的明确错误', () => {
    expect(() => parseWav16Mono(Buffer.from('not a wav file at all'))).toThrow(
      new RegExp(WAV_FORMAT_ERROR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    )
    const noData = buildWav({ data: Buffer.alloc(0) }).subarray(0, 40)
    noData.writeUInt32LE(0x7fffffff, 4) // 防止越界读
    expect(() => parseWav16Mono(Buffer.from(noData))).toThrow(/missing fmt chunk|missing data chunk/)
  })
})

// ---------------------------------------------- worker buildSherpaAsrConfig

function fakeModel(
  dir: string,
  fileName = 'model.int8.onnx'
): { dir: string; model: string; tokens: string } {
  return { dir, model: join(dir, fileName), tokens: join(dir, 'tokens.txt') }
}

describe('worker buildSherpaAsrConfig（识别器配置随 decode 移入 worker）', () => {
  it('sensevoice：senseVoice 子配置 + language + useInverseTextNormalization + tokens', () => {
    const config = buildSherpaAsrConfig({
      engineId: 'sensevoice',
      model: fakeModel('/models/sensevoice'),
      language: 'zh',
      sampleRate: 16000
    })
    expect(config).toMatchObject({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        senseVoice: {
          model: join('/models/sensevoice', 'model.int8.onnx'),
          language: 'zh',
          useInverseTextNormalization: 1
        },
        tokens: join('/models/sensevoice', 'tokens.txt'),
        numThreads: 1
      }
    })
  })

  it('sensevoice：不支持的语言收敛 auto', () => {
    const config = buildSherpaAsrConfig({
      engineId: 'sensevoice',
      model: fakeModel('/models/sensevoice'),
      language: 'fr'
    })
    const modelConfig = config['modelConfig'] as { senseVoice: { language: string } }
    expect(modelConfig.senseVoice.language).toBe('auto')
  })

  it('paraformer：paraformer 子配置，无 senseVoice 键（忽略 language）', () => {
    const config = buildSherpaAsrConfig({
      engineId: 'paraformer-zh',
      model: fakeModel('/models/paraformer-zh', 'model.onnx'),
      language: 'en'
    })
    const modelConfig = config['modelConfig'] as Record<string, unknown>
    expect(modelConfig).toMatchObject({
      paraformer: { model: join('/models/paraformer-zh', 'model.onnx') },
      tokens: join('/models/paraformer-zh', 'tokens.txt'),
      numThreads: 1
    })
    expect(modelConfig['senseVoice']).toBeUndefined()
  })
})

// --------------------------------------------------------- worker protocol

describe('sherpa ASR worker provider（FakeWorker 协议）', () => {
  it('默认 worker 脚本与本文件同目录（sherpa-asr-worker.mjs）', () => {
    expect(defaultSherpaAsrWorkerPath().endsWith(SHERPA_ASR_WORKER_FILE)).toBe(true)
    expect(SHERPA_ASR_WORKER_FILE).toBe('sherpa-asr-worker.mjs')
  })

  it('init(config) → ready → recognize(id, wavPath) → result → 单段 0..duration', async () => {
    const modelsDir = await tempDir('aurora-asr-w-models-')
    const modelDir = await makeAsrModelDir(modelsDir)
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const promise = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 1, 'worker spawn')
    const worker = driver.last()
    expect(worker.path).toBe('fake-sherpa-asr-worker.mjs')
    await until(() => worker.sentOf('init').length === 1, 'init message')
    expect(worker.sentOf('init')[0]).toEqual({
      type: 'init',
      config: { engine: 'sensevoice', modelDir, language: 'zh' }
    })

    worker.receive({ type: 'ready' })
    await until(() => worker.sentOf('recognize').length === 1, 'recognize message')
    const request = worker.sentOf('recognize')[0]!
    expect(request['wavPath']).toBe('/virtual/tone-1s.wav')
    expect(typeof request['id']).toBe('number')

    worker.receive({ type: 'result', id: request['id'], text: ' 你好世界 ', durationSec: 1.5 })
    const doc = await promise
    expect(doc).toEqual({
      version: 1,
      segments: [{ text: '你好世界', start: 0, end: 1.5, words: [] }]
    } satisfies TranscriptDoc)
    expect(worker.terminated).toBe(false)
  })

  it('同一 provider 连续识别复用 worker 单例（init 只发一次，id 递增）', async () => {
    const modelsDir = await tempDir('aurora-asr-w-reuse-')
    await makeAsrModelDir(modelsDir)
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const first = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    const worker = driver.last()
    worker.receive({ type: 'ready' })
    await until(() => worker.sentOf('recognize').length === 1)
    const id1 = worker.sentOf('recognize')[0]!['id']
    worker.receive({ type: 'result', id: id1, text: '一', durationSec: 1 })
    await first

    const second = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => worker.sentOf('recognize').length === 2)
    expect(driver.workers).toHaveLength(1)
    expect(worker.sentOf('init')).toHaveLength(1)
    const id2 = worker.sentOf('recognize')[1]!['id']
    expect(id2).not.toBe(id1)
    worker.receive({ type: 'result', id: id2, text: '二', durationSec: 2 })
    const doc = await second
    expect(doc.segments[0]!.text).toBe('二')
    expect(doc.segments[0]!.end).toBe(2)
  })

  it('init 加载失败（无 id，带 sherpa-worker-failed 前缀）→ 抛错并终止 worker', async () => {
    const modelsDir = await tempDir('aurora-asr-w-init-fail-')
    await makeAsrModelDir(modelsDir)
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const promise = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    driver.last().receive({
      type: 'error',
      message: `${SHERPA_WORKER_FAILED}: model load failed`
    })
    await expect(promise).rejects.toThrow(`${SHERPA_WORKER_FAILED}: model load failed`)
    expect(driver.last().terminated).toBe(true)
  })

  it('recognize 失败（带 id，如 wav 格式错误）→ 原样透传消息，worker 不终止', async () => {
    const modelsDir = await tempDir('aurora-asr-w-rec-fail-')
    await makeAsrModelDir(modelsDir)
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const promise = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    const worker = driver.last()
    worker.receive({ type: 'ready' })
    await until(() => worker.sentOf('recognize').length === 1)
    worker.receive({
      type: 'error',
      id: worker.sentOf('recognize')[0]!['id'],
      message: 'sherpa asr wav: not a RIFF/WAVE file'
    })
    await expect(promise).rejects.toThrow('sherpa asr wav: not a RIFF/WAVE file')
    expect(worker.terminated).toBe(false)
  })

  it('识别超时 → 拒绝在途请求、终止 worker、标记不可用', async () => {
    const modelsDir = await tempDir('aurora-asr-w-timeout-')
    await makeAsrModelDir(modelsDir)
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver, timeoutMs: 40 })

    const promise = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    const worker = driver.last()
    worker.receive({ type: 'ready' })
    await until(() => worker.sentOf('recognize').length === 1)
    await expect(promise).rejects.toThrow(`${SHERPA_WORKER_FAILED}: timeout`)
    expect(worker.terminated).toBe(true)
  })

  it('worker 崩退（exit）→ 拒绝在途请求；下一次调用尝试一次重启并成功', async () => {
    const modelsDir = await tempDir('aurora-asr-w-respawn-')
    await makeAsrModelDir(modelsDir)
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const first = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    const worker1 = driver.last()
    worker1.receive({ type: 'ready' })
    await until(() => worker1.sentOf('recognize').length === 1)
    worker1.exit(1)
    await expect(first).rejects.toThrow(SHERPA_WORKER_FAILED)
    expect(worker1.terminated).toBe(true)

    // 下一次调用单次重启：新 worker 收 init → ready → result 成功
    const second = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 2 && driver.last().sentOf('init').length === 1)
    const worker2 = driver.last()
    worker2.receive({ type: 'ready' })
    await until(() => worker2.sentOf('recognize').length === 1)
    worker2.receive({ type: 'result', id: worker2.sentOf('recognize')[0]!['id'], text: '回来了', durationSec: 3 })
    const doc = await second
    expect(doc.segments[0]!.text).toBe('回来了')
    expect(driver.workers).toHaveLength(2)
  })

  it('崩退重启后 init 再失败 → 该次调用抛错（不无限重启）', async () => {
    const modelsDir = await tempDir('aurora-asr-w-respawn-fail-')
    await makeAsrModelDir(modelsDir)
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const first = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    driver.last().receive({ type: 'ready' })
    await until(() => driver.last().sentOf('recognize').length === 1)
    driver.last().exit(2)
    await expect(first).rejects.toThrow(SHERPA_WORKER_FAILED)

    const second = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 2 && driver.last().sentOf('init').length === 1)
    driver.last().receive({
      type: 'error',
      message: `${SHERPA_WORKER_FAILED}: still broken`
    })
    await expect(second).rejects.toThrow(`${SHERPA_WORKER_FAILED}: still broken`)
    expect(driver.workers).toHaveLength(2)
  })

  it('worker 构造失败（工厂抛错）→ 抛 sherpa-worker-failed', async () => {
    const modelsDir = await tempDir('aurora-asr-w-spawn-fail-')
    await makeAsrModelDir(modelsDir)
    const provider = createSherpaAsrProvider({
      engineId: 'sensevoice',
      modelsDir,
      workerFactory: () => {
        throw new Error('cannot spawn')
      },
      workerPath: 'fake.mjs'
    })
    await expect(provider.recognize(mediaInput, ctxOf(), { language: 'zh' })).rejects.toThrow(
      `${SHERPA_WORKER_FAILED}: cannot spawn`
    )
  })

  it('空结果文本 → segments 为空', async () => {
    const modelsDir = await tempDir('aurora-asr-w-empty-')
    await makeAsrModelDir(modelsDir)
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const promise = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    const worker = driver.last()
    worker.receive({ type: 'ready' })
    await until(() => worker.sentOf('recognize').length === 1)
    worker.receive({ type: 'result', id: worker.sentOf('recognize')[0]!['id'], text: '   ', durationSec: 0 })
    const doc = await promise
    expect(doc).toEqual({ version: 1, segments: [] } satisfies TranscriptDoc)
  })

  it('语言变化（engine config 变化）→ 换 worker 单例并带新 language 重新 init', async () => {
    const modelsDir = await tempDir('aurora-asr-w-relang-')
    await makeAsrModelDir(modelsDir)
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const first = provider.recognize(mediaInput, ctxOf(), { language: 'zh' })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    const worker1 = driver.last()
    worker1.receive({ type: 'ready' })
    await until(() => worker1.sentOf('recognize').length === 1)
    worker1.receive({ type: 'result', id: worker1.sentOf('recognize')[0]!['id'], text: '甲', durationSec: 1 })
    await first

    const second = provider.recognize(mediaInput, ctxOf(), { language: 'en' })
    await until(() => driver.workers.length === 2 && driver.last().sentOf('init').length === 1)
    expect(worker1.terminated).toBe(true)
    const worker2 = driver.last()
    expect((worker2.sentOf('init')[0]!['config'] as Record<string, unknown>)['language']).toBe('en')
    worker2.receive({ type: 'ready' })
    await until(() => worker2.sentOf('recognize').length === 1)
    worker2.receive({ type: 'result', id: worker2.sentOf('recognize')[0]!['id'], text: '乙', durationSec: 1 })
    await second
  })

  it('abort：调用前已中止 → canceled 且不启动 worker；在途中止 → 结果到达后抛 canceled', async () => {
    const modelsDir = await tempDir('aurora-asr-w-abort-')
    await makeAsrModelDir(modelsDir)
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const pre = new AbortController()
    pre.abort()
    await expect(provider.recognize(mediaInput, ctxOf(pre.signal), { language: 'zh' })).rejects.toThrow(
      'canceled'
    )
    expect(driver.workers).toHaveLength(0)

    const during = new AbortController()
    const promise = provider.recognize(mediaInput, ctxOf(during.signal), { language: 'zh' })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    const worker = driver.last()
    worker.receive({ type: 'ready' })
    await until(() => worker.sentOf('recognize').length === 1)
    during.abort()
    worker.receive({ type: 'result', id: worker.sentOf('recognize')[0]!['id'], text: 'hello', durationSec: 1 })
    await expect(promise).rejects.toThrow('canceled')
    expect(worker.terminated).toBe(false)
  })
})
