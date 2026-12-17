import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  createSherpaProvider,
  findSherpaModelDir,
  type SherpaWorkerHandle
} from '../src/main/services/providers/tts-sherpa'

/**
 * sherpa TTS worker 协议单测（Plan 4 T6，Ruling R5）：
 * 用 FakeWorker 冒充 worker_threads，验证 init/ready、synth/result、error、
 * 超时与崩退（exit）路径，以及「崩退后下一次调用尝试一次重启、重启失败即抛
 * sherpa-worker-failed」。
 *
 * 另含真实 worker 集成测试（本地模型存在时运行）：真实 worker_threads +
 * sherpa-onnx-node 合成「你好 Aurora」，断言产出非空 WAV 数据。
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

/** 造一份最小的 sherpa 模型目录（激活判定只看文件存在性） */
async function makeSherpaModelDir(modelsDir: string): Promise<string> {
  const dir = join(modelsDir, 'tts-zh')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'model.onnx'), 'onnx', 'utf8')
  await writeFile(join(dir, 'tokens.txt'), 'tokens', 'utf8')
  return dir
}

type Listener = (...args: unknown[]) => void

/** 假 worker：记录下行消息，测试侧手动注入上行事件 */
class FakeWorker implements SherpaWorkerHandle {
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
  factory: (path: string) => SherpaWorkerHandle
  last(): FakeWorker
}

function fakeDriver(): Driver {
  const workers: FakeWorker[] = []
  return {
    workers,
    factory: (path: string): SherpaWorkerHandle => {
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

interface ProviderOverrides {
  modelsDir: string
  driver: Driver
  probe?: (wavPath: string) => Promise<number>
  timeoutMs?: number
}

function providerWith(overrides: ProviderOverrides) {
  return createSherpaProvider({
    modelsDir: overrides.modelsDir,
    ffprobeBin: 'ffprobe.exe',
    workerFactory: overrides.driver.factory,
    workerPath: 'fake-tts-sherpa-worker.mjs',
    probe: overrides.probe ?? (async () => 4000),
    ...(overrides.timeoutMs === undefined ? {} : { timeoutMs: overrides.timeoutMs })
  })
}

// --------------------------------------------------------- worker protocol

describe('sherpa worker provider（FakeWorker 协议）', () => {
  it('init(modelDir) → ready → synth → result：写出 16-bit WAV 并返回探测时长', async () => {
    const modelsDir = await tempDir('aurora-sw-models-')
    const modelDir = await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-sw-out-')
    const wavPath = join(outDir, 'hello.wav')
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const promise = provider.synthesize('你好', { language: 'zh', wavPath })
    await until(() => driver.workers.length === 1, 'worker spawn')
    const worker = driver.last()
    expect(worker.path).toBe('fake-tts-sherpa-worker.mjs')
    await until(() => worker.sentOf('init').length === 1, 'init message')
    expect(worker.sentOf('init')[0]).toEqual({ type: 'init', modelDir })

    worker.receive({ type: 'ready' })
    await until(() => worker.sentOf('synth').length === 1, 'synth message')
    const synth = worker.sentOf('synth')[0]!
    expect(synth['text']).toBe('你好')
    expect(synth['speed']).toBe(1)
    // 新协议（Plan 5 打包修复）：WAV 落盘在 worker 内完成，消息携带 wavPath。
    expect(synth['wavPath']).toBe(wavPath)
    await writeFile(
      String(synth['wavPath']),
      Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(64)])
    )

    worker.receive({
      type: 'result',
      id: synth['id'],
      wavPath,
      durationMs: 130
    })
    const result = await promise
    expect(result).toEqual({ wavPath, durationMs: 4000 })

    const buf = await readFile(wavPath)
    expect(buf.toString('ascii', 0, 4)).toBe('RIFF')
  })

  it('同一 provider 复用 worker（OfflineTts 单例；init 只发一次）', async () => {
    const modelsDir = await tempDir('aurora-sw-reuse-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-sw-reuse-out-')
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const first = provider.synthesize('一', {
      language: 'zh',
      wavPath: join(outDir, 'a.wav')
    })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    const worker = driver.last()
    worker.receive({ type: 'ready' })
    await until(() => worker.sentOf('synth').length === 1)
    const id1 = worker.sentOf('synth')[0]!['id']
    const synth1 = worker.sentOf('synth')[0]!
    await writeFile(String(synth1['wavPath']), Buffer.from('RIFF'))
    worker.receive({ type: 'result', id: id1, wavPath: String(synth1['wavPath']), durationMs: 50 })
    await first

    const second = provider.synthesize('二', {
      language: 'zh',
      wavPath: join(outDir, 'b.wav')
    })
    await until(() => worker.sentOf('synth').length === 2)
    expect(driver.workers).toHaveLength(1)
    expect(worker.sentOf('init')).toHaveLength(1)
    const id2 = worker.sentOf('synth')[1]!['id']
    expect(id2).not.toBe(id1)
    const synth2 = worker.sentOf('synth')[1]!
    await writeFile(String(synth2['wavPath']), Buffer.from('RIFF'))
    worker.receive({ type: 'result', id: id2, wavPath: String(synth2['wavPath']), durationMs: 50 })
    await second
  })

  it('init 返回 error（无 id）→ 抛 sherpa-worker-failed 并终止 worker', async () => {
    const modelsDir = await tempDir('aurora-sw-init-fail-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-sw-init-fail-out-')
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const promise = provider.synthesize('hi', {
      language: 'en',
      wavPath: join(outDir, 'x.wav')
    })
    await until(() => driver.workers.length === 1)
    driver.last().receive({ type: 'error', message: 'model load failed' })
    await expect(promise).rejects.toThrow('sherpa-worker-failed')
    expect(driver.last().terminated).toBe(true)
  })

  it('synth 返回 error（带 id）→ 该请求抛 sherpa-worker-failed', async () => {
    const modelsDir = await tempDir('aurora-sw-synth-fail-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-sw-synth-fail-out-')
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const promise = provider.synthesize('hi', {
      language: 'en',
      wavPath: join(outDir, 'x.wav')
    })
    await until(() => driver.workers.length === 1)
    const worker = driver.last()
    worker.receive({ type: 'ready' })
    await until(() => worker.sentOf('synth').length === 1)
    worker.receive({ type: 'error', id: worker.sentOf('synth')[0]!['id'], message: 'boom' })
    await expect(promise).rejects.toThrow('sherpa-worker-failed: boom')
  })

  it('synth 超时 → 拒绝在途请求、终止 worker、标记不可用', async () => {
    const modelsDir = await tempDir('aurora-sw-timeout-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-sw-timeout-out-')
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver, timeoutMs: 40 })

    const promise = provider.synthesize('hi', {
      language: 'en',
      wavPath: join(outDir, 'x.wav')
    })
    await until(() => driver.workers.length === 1)
    const worker = driver.last()
    worker.receive({ type: 'ready' })
    await until(() => worker.sentOf('synth').length === 1)
    await expect(promise).rejects.toThrow('sherpa-worker-failed: timeout')
    expect(worker.terminated).toBe(true)
  })

  it('worker 崩退（exit）→ 拒绝在途请求；下一次调用触发一次重启，重启 init 失败即抛错', async () => {
    const modelsDir = await tempDir('aurora-sw-respawn-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-sw-respawn-out-')
    const driver = fakeDriver()
    const provider = providerWith({ modelsDir, driver })

    const first = provider.synthesize('崩前', {
      language: 'zh',
      wavPath: join(outDir, 'a.wav')
    })
    await until(() => driver.workers.length === 1 && driver.last().sentOf('init').length === 1)
    const worker1 = driver.last()
    worker1.receive({ type: 'ready' })
    await until(() => worker1.sentOf('synth').length === 1)
    worker1.exit(1)
    await expect(first).rejects.toThrow('sherpa-worker-failed')

    // 下一次调用尝试一次重启：新 worker 收到 init，回 error → 该次调用失败
    const second = provider.synthesize('崩后', {
      language: 'zh',
      wavPath: join(outDir, 'b.wav')
    })
    await until(() => driver.workers.length === 2 && driver.last().sentOf('init').length === 1)
    driver.last().receive({ type: 'error', message: 'still broken' })
    await expect(second).rejects.toThrow('sherpa-worker-failed: still broken')
    expect(driver.workers).toHaveLength(2)
  })

  it('worker 构造失败（工厂抛错）→ 抛 sherpa-worker-failed', async () => {
    const modelsDir = await tempDir('aurora-sw-spawn-fail-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-sw-spawn-fail-out-')
    const provider = createSherpaProvider({
      modelsDir,
      ffprobeBin: 'ffprobe.exe',
      workerFactory: () => {
        throw new Error('cannot spawn')
      },
      workerPath: 'fake.mjs',
      probe: async () => 1
    })
    await expect(
      provider.synthesize('hi', { language: 'en', wavPath: join(outDir, 'x.wav') })
    ).rejects.toThrow('sherpa-worker-failed: cannot spawn')
  })
})

// ------------------------------------------------------ 真 worker 集成测试

const localModelsDir = join(process.cwd(), 'resources', 'models')
const localModelDir = findSherpaModelDir(localModelsDir)

describe.skipIf(localModelDir === null)('sherpa worker 真实集成（本地模型）', () => {
  it(
    '真实 worker_threads 合成「你好 Aurora」并写出非空 WAV',
    async () => {
      const outDir = await tempDir('aurora-sw-real-')
      const wavPath = join(outDir, 'hello-aurora.wav')
      const provider = createSherpaProvider({
        modelsDir: localModelsDir,
        ffprobeBin: 'ffprobe.exe',
        probe: async () => 1234
      })
      const result = await provider.synthesize('你好 Aurora', { language: 'zh', wavPath })
      expect(result).toEqual({ wavPath, durationMs: 1234 })
      const buf = await readFile(wavPath)
      // 44 字节头之外必须有采样数据（samples.length > 0 的落盘证据）
      expect(buf.length).toBeGreaterThan(44)
      expect(buf.readUInt32LE(40)).toBeGreaterThan(0)
      expect(buf.readUInt32LE(24)).toBeGreaterThan(8000)
    },
    30000
  )
})
