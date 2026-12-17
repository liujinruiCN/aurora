import { existsSync, readdirSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { TtsProvider, TtsResult, TtsSynthesizeOptions } from '@shared/providers'
import { probeDurationMs } from './ffprobe'

/**
 * sherpa-onnx VITS TTS provider —— 首选路径（Plan 4 T6：worker 线程化；
 * Plan 5 T3：接通 MeloTTS zh_en 目录语音包）。
 *
 * 原生模块 sherpa-onnx-node 的加载与推理全部在 `tts-sherpa-worker.mjs`（worker_threads）
 * 内完成，主进程只负责：懒启动 worker 一次、请求排队/超时、WAV 编码落盘、时长探测。
 * 协议：
 *   主线程 → worker：{ type: 'init', modelDir } | { type: 'synth', id, text, speed }
 *   worker → 主线程：{ type: 'ready' } | { type: 'result', id, samples, sampleRate } | { type: 'error', id?, message }
 *
 * 语言（Plan 5 T3）：MeloTTS zh_en 为双语模型，`opts.language` 被接受但**忽略**
 * （同一模型读取中英混排文本）；sid/speed 沿用默认（sid=0、speed=1）。
 *
 * 故障语义（Ruling R5）：
 * - worker exit / init 失败 / 合成超时（默认 120s）→ 拒绝全部在途请求并 mark dead，
 *   provider 抛 `sherpa-worker-failed: ...`；下一次 synth 尝试一次重启，重启再失败即抛错。
 * - TTS 服务捕获含 `sherpa-worker-failed` 的错误 → 本次请求降级 SAPI 并带 degraded 标记。
 *
 * 沙箱模型目录约定（运行时激活，任一存在即激活，优先级按数组顺序）：
 *   `<modelsDir>/tts-zh/`     ← 首选（MeloTTS 语音包 tts-melo 解包内容）
 *   `<modelsDir>/tts-sherpa/` ← 备用（手动放置）
 * 激活判定 = 目录内存在 `*.onnx`（优先 model.onnx）且存在 `tokens.txt`（lexicon.txt 可选）。
 *
 * worker 脚本路径（记录实际方案，Plan 4 T6）：
 * `import.meta.url` 在 vitest（ESM 直跑源码）下指向本源文件，取同目录 worker 即可；
 * electron-vite 主进程为 CJS 产物，rolldown 对非 ESM 输出把 `import.meta.url`
 * polyfill 为 `pathToFileURL(__filename).href`（已核实 out/main/index.js），
 * 构建插件（electron.vite.config.ts）把 worker 原样 emit 到 out/main/ 与 index.js 同目录，
 * 因此同一表达式在开发与打包产物中都能解析到 worker。
 */

/** 候选模型目录名（顺序即优先级；同时记录在 resources/bin/README.md） */
export const SHERPA_MODEL_DIR_NAMES = ['tts-zh', 'tts-sherpa'] as const

/** worker 失败错误前缀（服务层据此降级 SAPI，Ruling R5） */
export const SHERPA_WORKER_FAILED = 'sherpa-worker-failed'

/** worker 脚本文件名（与 tts-sherpa-worker.mjs 同目录） */
export const SHERPA_WORKER_FILE = 'tts-sherpa-worker.mjs'

const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_SAMPLE_RATE = 22050

/**
 * worker_threads.Worker 的最小结构（测试注入 FakeWorker；不直接依赖 Worker 类型，
 * 便于单测模拟 message/error/exit 事件）。
 */
export interface SherpaWorkerHandle {
  on(event: string, listener: (...args: unknown[]) => void): unknown
  postMessage(message: unknown): void
  terminate(): unknown
}

export type SherpaWorkerFactory = (workerPath: string) => SherpaWorkerHandle

export interface SherpaAudio {
  wavPath: string
  durationMs: number
}

/** 目录内查找 VITS 主模型：优先 model.onnx，其次首个 *.onnx */
function findOnnxFile(dir: string): string | null {
  const preferred = join(dir, 'model.onnx')
  if (existsSync(preferred)) return preferred
  try {
    const match = readdirSync(dir).find((file) => file.toLowerCase().endsWith('.onnx'))
    return match === undefined ? null : join(dir, match)
  } catch {
    return null
  }
}

/** 模型激活判定：返回可用的模型目录；未就绪返回 null（服务层据此回退 SAPI） */
export function findSherpaModelDir(modelsDir: string): string | null {
  for (const name of SHERPA_MODEL_DIR_NAMES) {
    const dir = join(modelsDir, name)
    if (!existsSync(dir)) continue
    if (!existsSync(join(dir, 'tokens.txt'))) continue
    if (findOnnxFile(dir) === null) continue
    return dir
  }
  return null
}

/**
 * 16-bit PCM WAV 编码器（单声道）：44 字节 RIFF 头 + 小端 int16 采样。
 * 采样裁剪到 [-1,1]；1 → 32767，-1 → -32768（非对称抬升避免溢出）。
 */
export function encodeWav16(samples: Float32Array, sampleRate: number): Buffer {
  const dataSize = samples.length * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16) // fmt chunk size
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28) // byte rate = rate * channels * bytes
  buf.writeUInt16LE(2, 32) // block align
  buf.writeUInt16LE(16, 34) // bits per sample
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i] ?? 0))
    buf.writeInt16LE(Math.round(value < 0 ? value * 0x8000 : value * 0x7fff), 44 + i * 2)
  }
  return buf
}

/** 默认 worker 路径：与本文件同目录（见文件头「worker 脚本路径」注释） */
export function defaultSherpaWorkerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), SHERPA_WORKER_FILE)
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export interface SherpaProviderDeps {
  /** 模型根目录（<userData>/models 或 resources/models） */
  modelsDir: string
  /** ffprobe.exe 绝对路径（durationMs 探测；失败回退采样数换算） */
  ffprobeBin: string
  /** 测试注入：wav 时长探测（默认 ffprobe） */
  probe?: (wavPath: string) => Promise<number>
  /** 测试注入：worker 工厂（默认 new Worker(workerPath)） */
  workerFactory?: SherpaWorkerFactory
  /** 测试注入：worker 脚本路径（默认与本文件同目录） */
  workerPath?: string
  /** 测试注入：init/单次合成超时（默认 120s） */
  timeoutMs?: number
}

interface PendingRequest {
  resolve(audio: SherpaAudio): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

interface ReadyWaiter {
  resolve(): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

/**
 * 创建 sherpa provider：懒启动 worker 一次；synth 串行（Promise 链）；
 * 全部故障路径统一抛 `sherpa-worker-failed: ...`（服务层降级钩子）。
 */
export function createSherpaProvider(deps: SherpaProviderDeps): TtsProvider {
  const probe = deps.probe ?? ((wavPath: string) => probeDurationMs(deps.ffprobeBin, wavPath))
  const workerPath = deps.workerPath ?? defaultSherpaWorkerPath()
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const factory: SherpaWorkerFactory =
    deps.workerFactory ?? ((path) => new Worker(path) as unknown as SherpaWorkerHandle)

  /** 当前 worker（null = 未启动或已死亡；下次 synth 触发一次重启） */
  let worker: SherpaWorkerHandle | null = null
  let ready = false
  let nextId = 1
  const pending = new Map<number, PendingRequest>()
  let readyWaiter: ReadyWaiter | null = null
  /** 串行链：所有 synth（含 init/重启）排队执行，保证协议顺序与单例语义 */
  let chain: Promise<unknown> = Promise.resolve()

  function failPending(message: string): void {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error(message))
    }
    pending.clear()
  }

  function failReadyWaiter(message: string): void {
    const waiter = readyWaiter
    readyWaiter = null
    if (waiter !== null) {
      clearTimeout(waiter.timer)
      waiter.reject(new Error(message))
    }
  }

  /** 标记 worker 不可用：终止、拒绝全部在途请求（Ruling R5：一次失败即整体失效） */
  function killWorker(message: string): void {
    const dying = worker
    worker = null
    ready = false
    failReadyWaiter(message)
    failPending(message)
    if (dying !== null) {
      try {
        dying.terminate()
      } catch {
        // worker 可能已退出；终止失败不影响故障标记
      }
    }
  }

  function onMessage(message: unknown): void {
    if (message === null || typeof message !== 'object') return
    const msg = message as {
      type?: unknown
      id?: unknown
      message?: unknown
      wavPath?: unknown
      durationMs?: unknown
    }
    if (msg.type === 'ready') {
      ready = true
      const waiter = readyWaiter
      readyWaiter = null
      if (waiter !== null) {
        clearTimeout(waiter.timer)
        waiter.resolve()
      }
      return
    }
    if (msg.type === 'result') {
      const id = typeof msg.id === 'number' ? msg.id : -1
      const entry = pending.get(id)
      if (entry === undefined) return
      pending.delete(id)
      clearTimeout(entry.timer)
      // worker 内完成 WAV 落盘（Electron 打包态禁止 TypedArray 跨界），只回传路径与时长
      if (
        typeof msg.wavPath !== 'string' ||
        msg.wavPath.length === 0 ||
        typeof msg.durationMs !== 'number' ||
        !Number.isFinite(msg.durationMs) ||
        msg.durationMs <= 0
      ) {
        entry.reject(new Error(`${SHERPA_WORKER_FAILED}: invalid audio result`))
        return
      }
      entry.resolve({ wavPath: msg.wavPath, durationMs: msg.durationMs })
      return
    }
    if (msg.type === 'error') {
      const detail =
        typeof msg.message === 'string' && msg.message.length > 0
          ? msg.message
          : 'unknown worker error'
      if (typeof msg.id === 'number') {
        const entry = pending.get(msg.id)
        if (entry === undefined) return
        pending.delete(msg.id)
        clearTimeout(entry.timer)
        entry.reject(new Error(`${SHERPA_WORKER_FAILED}: ${detail}`))
      } else {
        // 无 id：init 失败，worker 整体不可用
        killWorker(`${SHERPA_WORKER_FAILED}: ${detail}`)
      }
    }
  }

  /** 启动 worker 并等待 ready（init 失败/超时/退出都会以 sherpa-worker-failed 拒绝） */
  function spawnWorker(modelDir: string): Promise<void> {
    let spawned: SherpaWorkerHandle
    try {
      spawned = factory(workerPath)
    } catch (err) {
      console.error('[tts-worker] spawn threw:', workerPath, (err as Error)?.stack ?? errorMessage(err))
      return Promise.reject(new Error(`${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`))
    }
    worker = spawned
    ready = false
    // 迟到的消息（worker 已被换下/终止）一律忽略，避免旧 worker 复活状态
    spawned.on('message', (message) => {
      if (worker !== spawned) return
      onMessage(message)
    })
    spawned.on('error', (err) => {
      console.error('[tts-worker] error event:', (err as Error)?.stack ?? errorMessage(err))
      if (worker !== spawned) return
      killWorker(`${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`)
    })
    spawned.on('exit', (code) => {
      console.error('[tts-worker] exit event:', code)
      if (worker !== spawned) return
      killWorker(
        `${SHERPA_WORKER_FAILED}: worker exited (${typeof code === 'number' ? code : 'unknown'})`
      )
    })
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (readyWaiter === null) return
        killWorker(`${SHERPA_WORKER_FAILED}: init timeout after ${timeoutMs}ms`)
      }, timeoutMs)
      readyWaiter = { resolve, reject, timer }
      try {
        spawned.postMessage({ type: 'init', modelDir })
      } catch (err) {
        killWorker(`${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`)
      }
    })
  }

  /** 单次合成请求（超时按 worker 故障处理：拒绝全部在途并终止） */
  function requestSynth(text: string, speed: number, wavPath: string): Promise<SherpaAudio> {
    const active = worker
    if (active === null) {
      return Promise.reject(new Error(`${SHERPA_WORKER_FAILED}: worker unavailable`))
    }
    const id = nextId++
    return new Promise<SherpaAudio>((resolve, reject) => {
      const timer = setTimeout(() => {
        killWorker(`${SHERPA_WORKER_FAILED}: timeout after ${timeoutMs}ms`)
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      try {
        active.postMessage({ type: 'synth', id, text, speed, wavPath })
      } catch (err) {
        killWorker(`${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`)
      }
    })
  }

  /** 串行执行（失败不中断后续任务），保证同一时刻至多一个在途合成 */
  function runSerial<T>(job: () => Promise<T>): Promise<T> {
    const run = chain.then(job, job)
    chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  return {
    id: 'sherpa',
    async synthesize(text: string, opts: TtsSynthesizeOptions): Promise<TtsResult> {
      // opts.language 有意忽略：MeloTTS zh_en 双语模型同时读中英文本（Plan 5 T3）。
      return runSerial(async () => {
        const modelDir = findSherpaModelDir(deps.modelsDir)
        if (modelDir === null) throw new Error('sherpa tts model not found')
        if (worker === null || !ready) {
          // 惰性启动 / 崩溃后的一次重启（重启再失败即抛 sherpa-worker-failed）
          await spawnWorker(modelDir)
        }
        const audio = await requestSynth(text, 1, opts.wavPath)
        if (!existsSync(audio.wavPath)) {
          throw new Error('sherpa tts produced no wav file')
        }
        let durationMs: number
        try {
          durationMs = await probe(audio.wavPath)
        } catch {
          durationMs = audio.durationMs
        }
        return { wavPath: audio.wavPath, durationMs }
      })
    }
  }
}
