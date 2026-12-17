import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { EngineId, RecognitionOptions } from '@shared/recognition'
import type {
  ProviderInput,
  ProviderRecognizeOptions,
  RecognitionProvider,
  RecognizeContext,
  SupportCheck
} from '@shared/providers'
import type { TranscriptDoc, TranscriptSegment } from '@shared/transcript'

/**
 * sherpa-onnx 质量 ASR provider —— worker 客户端（Plan 5 T5，阻断项 R7）。
 *
 * 原生模块 sherpa-onnx-node 的加载与推理全部在 `sherpa-asr-worker.mjs`
 * （worker_threads）内完成，主进程只负责：懒启动 worker 一次、engine 配置
 * （engine+modelDir+language）变更时换 worker、请求排队/超时、结果映射。
 * 主线程**零**同步 decode、零 createRequire（grep 兜底：原生模块 require 仅存在于
 * `sherpa-asr-worker.mjs` / `tts-sherpa-worker.mjs` 两个 worker 文件内）。
 * 协议：
 *   主线程 → worker：{ type: 'init', config: { engine, modelDir, language } }
 *                    { type: 'recognize', id, wavPath }
 *   worker → 主线程：{ type: 'ready' }
 *                    { type: 'result', id, text, durationSec }
 *                    { type: 'error', id?, message }
 *
 * 契约：recognize 收到的 input 已是 RecognitionService 预处理后的 **16kHz 单声道
 * wav**（ffmpeg `-ac 1 -ar 16000`）。wav 读取/解析/解码均在 worker 内完成
 * （解析器为共享模块 wav16.mjs）；主线程只传路径与拿回 { text, durationSec }。
 *
 * R2 裁定：sherpa 非流式识别不提供词级时间戳 → 单段结果 `{ text, start: 0,
 * end: durationSec, words: [] }`，由下游 interpolate 近似内插；provider 标记
 * `approxTimeline: true`，UI 显示「近似时间轴（无词级时间戳）」。
 *
 * 线程/生命周期语义（复用 TTS worker 模式，T6）：
 * - 同一 engine 配置的连续识别复用同一 worker 单例（init 只发一次）；
 * - 识别语言切换（sensevoice）导致 engine 配置变化 → 终止旧 worker、下一次调用
 *   重新 init（worker 实例即一个配置）；
 * - worker exit / init 失败 / 识别超时（默认 120s）→ 拒绝全部在途请求并 mark dead，
 *   协议层故障统一抛 `sherpa-worker-failed: ...`；下一次调用尝试**一次**重启，
 *   重启再失败即抛错（RecognitionService 将其作为 job error 事件上抛，不静默）；
 * - 单次识别失败（带 id 的 error，如 wav 格式不符）→ 原样透传消息，worker 不终止。
 *
 * worker 脚本路径（记录实际方案）：`import.meta.url` 在 vitest（ESM 直跑源码）下
 * 指向本源文件，取同目录 worker 即可；electron-vite 主进程为 CJS 产物，rolldown
 * 对非 ESM 输出把 `import.meta.url` polyfill 为 `pathToFileURL(__filename).href`
 * （已核实 out/main/index.js），构建插件（electron.vite.config.ts）把 worker 与
 * 共享 wav16.mjs 原样 emit 到 out/main/ 与 index.js 同目录，因此同一表达式在开发
 * 与打包产物中都能解析到 worker。
 */

export type SherpaAsrEngineId = 'sensevoice' | 'paraformer-zh'

/** 本 provider 支持的引擎（顺序即默认优先级） */
export const SHERPA_ASR_ENGINES: readonly SherpaAsrEngineId[] = ['sensevoice', 'paraformer-zh']

/** 模型目录候选名（顺序即优先级；scripts/fetch-models.mjs 解包到第一项） */
export const SHERPA_ASR_MODEL_DIR_NAMES: Record<SherpaAsrEngineId, readonly string[]> = {
  sensevoice: ['sensevoice', 'asr-sensevoice'],
  'paraformer-zh': ['paraformer-zh', 'asr-paraformer-zh']
}

/** worker 失败错误前缀（协议层故障：init 失败 / 崩退 / 超时） */
export const SHERPA_WORKER_FAILED = 'sherpa-worker-failed'

/** worker 脚本文件名（与本文件同目录） */
export const SHERPA_ASR_WORKER_FILE = 'sherpa-asr-worker.mjs'

/** SenseVoice 支持的语言集合（其余值收敛到 auto）；paraformer-zh 仅中文，忽略 language */
const SENSEVOICE_LANGUAGES = new Set(['auto', 'zh', 'en', 'ja', 'ko', 'yue'])

const DEFAULT_TIMEOUT_MS = 120_000

export interface SherpaAsrModel {
  /** 模型目录（绝对路径） */
  dir: string
  /** 主模型 *.onnx（优先 model.int8.onnx，其次 model.onnx，最后首个 *.onnx） */
  model: string
  /** tokens.txt（激活判定必需） */
  tokens: string
}

/** 目录内挑选主模型文件：int8 优先（体积小、CPU 快），其后 fp32，再退首个 *.onnx */
function pickModelFile(dir: string): string | null {
  const preferred = ['model.int8.onnx', 'model.onnx']
  for (const name of preferred) {
    const path = join(dir, name)
    if (existsSync(path)) return path
  }
  try {
    const match = readdirSync(dir).find((file) => file.toLowerCase().endsWith('.onnx'))
    return match === undefined ? null : join(dir, match)
  } catch {
    return null
  }
}

/**
 * 模型激活判定：候选目录内存在 tokens.txt 且存在 *.onnx。
 * 未就绪返回 null（supports → available:false reason 'model missing'）。
 */
export function findAsrModel(modelsDir: string, engineId: SherpaAsrEngineId): SherpaAsrModel | null {
  for (const name of SHERPA_ASR_MODEL_DIR_NAMES[engineId]) {
    const dir = join(modelsDir, name)
    if (!existsSync(join(dir, 'tokens.txt'))) continue
    const model = pickModelFile(dir)
    if (model === null) continue
    return { dir, model, tokens: join(dir, 'tokens.txt') }
  }
  return null
}

/**
 * worker_threads.Worker 的最小结构（测试注入 FakeWorker；不直接依赖 Worker 类型，
 * 便于单测模拟 message/error/exit 事件）。
 */
export interface SherpaAsrWorkerHandle {
  on(event: string, listener: (...args: unknown[]) => void): unknown
  postMessage(message: unknown): void
  terminate(): unknown
}

export type SherpaAsrWorkerFactory = (workerPath: string) => SherpaAsrWorkerHandle

/** 默认 worker 路径：与本文件同目录（见文件头「worker 脚本路径」注释） */
export function defaultSherpaAsrWorkerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), SHERPA_ASR_WORKER_FILE)
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export interface SherpaAsrProviderDeps {
  engineId: SherpaAsrEngineId
  /** 模型根目录（dev: resources/models；生产: userData/aurora/models） */
  modelsDir: string
  /** 测试注入：worker 工厂（默认 new Worker(workerPath)） */
  workerFactory?: SherpaAsrWorkerFactory
  /** 测试注入：worker 脚本路径（默认与本文件同目录） */
  workerPath?: string
  /** 测试注入：init/单次识别超时（默认 120s） */
  timeoutMs?: number
}

/** worker 实例对应的 engine 配置（config 变化即换 worker） */
interface WorkerConfig {
  engine: SherpaAsrEngineId
  modelDir: string
  language: string
}

function configKeyOf(config: WorkerConfig): string {
  return `${config.engine}|${config.modelDir}|${config.language}`
}

interface RecognizeResult {
  text: string
  durationSec: number
}

interface PendingRequest {
  resolve(result: RecognizeResult): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

interface ReadyWaiter {
  resolve(): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

/**
 * 创建 sherpa ASR provider：懒启动 worker 一次；识别串行（Promise 链）；
 * 协议层故障统一抛 `sherpa-worker-failed: ...`（RecognitionService 事件错误）。
 */
export function createSherpaAsrProvider(deps: SherpaAsrProviderDeps): RecognitionProvider {
  const engineId = deps.engineId
  const workerPath = deps.workerPath ?? defaultSherpaAsrWorkerPath()
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const factory: SherpaAsrWorkerFactory =
    deps.workerFactory ?? ((path) => new Worker(path) as unknown as SherpaAsrWorkerHandle)
  const label = engineId === 'sensevoice' ? 'SenseVoice' : 'Paraformer zh'

  /** 当前 worker（null = 未启动或已死亡；下次识别触发一次重启） */
  let worker: SherpaAsrWorkerHandle | null = null
  let ready = false
  /** 当前 worker 的 engine 配置 key（null = 无活跃 worker） */
  let activeKey: string | null = null
  let nextId = 1
  const pending = new Map<number, PendingRequest>()
  let readyWaiter: ReadyWaiter | null = null
  /** 串行链：所有识别（含 init/重启）排队执行，保证协议顺序与单例语义 */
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

  /** 标记 worker 不可用：终止、拒绝全部在途请求（一次失败即整体失效，R7） */
  function killWorker(message: string): void {
    const dying = worker
    worker = null
    ready = false
    activeKey = null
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
      text?: unknown
      durationSec?: unknown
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
      const text = typeof msg.text === 'string' ? msg.text.trim() : ''
      const durationSec =
        typeof msg.durationSec === 'number' && msg.durationSec >= 0 ? msg.durationSec : 0
      entry.resolve({ text, durationSec })
      return
    }
    if (msg.type === 'error') {
      const detail =
        typeof msg.message === 'string' && msg.message.length > 0
          ? msg.message
          : 'unknown worker error'
      if (typeof msg.id === 'number') {
        // 单次识别失败（如 wav 格式不符）：原样透传，worker 保持可用
        const entry = pending.get(msg.id)
        if (entry === undefined) return
        pending.delete(msg.id)
        clearTimeout(entry.timer)
        entry.reject(new Error(detail))
      } else {
        // 无 id：init/加载失败（worker 消息已带 sherpa-worker-failed 前缀），整体不可用
        killWorker(detail)
      }
    }
  }

  /** 启动 worker 并等待 ready（init 失败/超时/退出都会以 sherpa-worker-failed 拒绝） */
  function spawnWorker(config: WorkerConfig): Promise<void> {
    let spawned: SherpaAsrWorkerHandle
    try {
      spawned = factory(workerPath)
    } catch (err) {
      return Promise.reject(new Error(`${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`))
    }
    worker = spawned
    ready = false
    activeKey = configKeyOf(config)
    // 迟到的消息（worker 已被换下/终止）一律忽略，避免旧 worker 复活状态
    spawned.on('message', (message) => {
      if (worker !== spawned) return
      onMessage(message)
    })
    spawned.on('error', (err) => {
      if (worker !== spawned) return
      killWorker(`${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`)
    })
    spawned.on('exit', (code) => {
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
        spawned.postMessage({ type: 'init', config })
      } catch (err) {
        killWorker(`${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`)
      }
    })
  }

  /** 保证 worker 就绪：同配置复用；配置变化（如语言切换）换 worker；死亡后单次重启 */
  function ensureWorker(config: WorkerConfig): Promise<void> {
    const key = configKeyOf(config)
    if (worker !== null && ready && activeKey === key) return Promise.resolve()
    if (worker !== null) {
      // engine 配置变化：旧 worker 的识别器不再匹配，换新实例（串行链上无在途请求）
      killWorker(`${SHERPA_WORKER_FAILED}: engine config changed`)
    }
    return spawnWorker(config)
  }

  /** 单次识别请求（超时按 worker 故障处理：拒绝全部在途并终止） */
  function requestRecognize(wavPath: string): Promise<RecognizeResult> {
    const active = worker
    if (active === null) {
      return Promise.reject(new Error(`${SHERPA_WORKER_FAILED}: worker unavailable`))
    }
    const id = nextId++
    return new Promise<RecognizeResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        killWorker(`${SHERPA_WORKER_FAILED}: timeout after ${timeoutMs}ms`)
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      try {
        active.postMessage({ type: 'recognize', id, wavPath })
      } catch (err) {
        killWorker(`${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`)
      }
    })
  }

  /** 串行执行（失败不中断后续任务），保证同一时刻至多一个在途识别 */
  function runSerial<T>(job: () => Promise<T>): Promise<T> {
    const run = chain.then(job, job)
    chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** sensevoice 语言收敛；paraformer 忽略 language（固定中文） */
  function workerLanguageOf(language: string | undefined): string {
    if (engineId !== 'sensevoice') return 'auto'
    return language !== undefined && SENSEVOICE_LANGUAGES.has(language) ? language : 'auto'
  }

  return {
    id: engineId as EngineId,
    label,
    approxTimeline: true,
    supports(options: RecognitionOptions): SupportCheck {
      if (options.engine !== engineId) {
        return { ok: false, reason: `sherpa asr provider (${engineId}) cannot run engine '${options.engine}'` }
      }
      if (findAsrModel(deps.modelsDir, engineId) === null) {
        return {
          ok: false,
          reason: `sherpa asr model missing: ${engineId} (expected ${join(deps.modelsDir, SHERPA_ASR_MODEL_DIR_NAMES[engineId][0] ?? engineId)})`
        }
      }
      return { ok: true }
    },
    async recognize(
      input: ProviderInput,
      ctx: RecognizeContext,
      opts?: ProviderRecognizeOptions
    ): Promise<TranscriptDoc> {
      if (input.kind !== 'media') {
        throw new Error(`sherpa asr provider only supports media input (got '${input.kind}')`)
      }
      const model = findAsrModel(deps.modelsDir, engineId)
      if (model === null) throw new Error(`sherpa asr model not found (${engineId})`)
      if (ctx.signal.aborted) throw new Error('canceled')
      const language = workerLanguageOf(opts?.language)

      return runSerial(async () => {
        if (ctx.signal.aborted) throw new Error('canceled')
        // 惰性启动 / 崩溃后的一次重启 / 配置变化换 worker（失败即抛 sherpa-worker-failed）
        await ensureWorker({ engine: engineId, modelDir: model.dir, language })
        const result = await requestRecognize(input.path)
        if (ctx.signal.aborted) throw new Error('canceled')
        ctx.onProgress(1)
        if (result.text.length === 0) return { version: 1, segments: [] }

        // R2：无词级时间戳 → 整段 0..durationSec，words=[]（interpolate 兜底）
        const segment: TranscriptSegment = {
          text: result.text,
          start: 0,
          end: result.durationSec,
          words: []
        }
        return { version: 1, segments: [segment] }
      })
    }
  }
}
