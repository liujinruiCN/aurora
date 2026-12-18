import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { SpeakerTurn } from '@shared/transcript/speakers'
import {
  defaultSherpaAsrWorkerPath,
  SHERPA_WORKER_FAILED,
  type SherpaAsrWorkerFactory,
  type SherpaAsrWorkerHandle
} from './sherpa-asr'

/**
 * 本地说话人分离（Plan 6 T4 / issue #9，Ruling U4）—— sherpa worker 客户端。
 *
 * 运行在 RecognitionService 层（stt 成功后对 16k 单声道 wav 做一次 diarization），
 * 与 ASR provider 解耦；复用同一个 worker 脚本（`sherpa-asr-worker.mjs`，独立
 * worker 实例）：懒启动一次，init 携带 `{ diarization: { segmentationModel,
 * embeddingModel, threshold } }`，worker 内维护独立于 recognizer 的
 * OfflineSpeakerDiarization 单例。
 *
 * 模型（两级资产，均就绪才可用；见 findDiarizationModels）：
 * - 分段：`<modelsDir>/diarize-seg/*.onnx`（pyannote segmentation 3.0 归档解包）；
 * - 嵌入：`<modelsDir>/speaker-embed/*.onnx`（CAM++ 单文件重命名为 model.onnx）。
 *
 * 协议（worker 侧见 sherpa-asr-worker.mjs 文件头）：
 *   主线程 → worker：{ type: 'init', config: { diarization: { ... } } }
 *                    { type: 'diarize', id, wavPath, threshold? }
 *   worker → 主线程：{ type: 'ready' } / { type: 'result', id, turns } / { type: 'error', id?, message }
 *
 * 线程/生命周期语义与 sherpa-asr.ts 一致：模型缺失 → availability 报不可用且
 * diarize 直接拒绝（不启动 worker）；协议层故障统一抛 `sherpa-worker-failed: ...`；
 * 一次失败即终止 worker，下次调用尝试一次重启；超时按故障处理（默认 300s，
 * 长音频 diarization 为同步 CPU 密集调用）。
 */

/** 分段模型目录名（scripts/fetch-models.mjs 与 ModelManager catalog 同名） */
export const DIARIZE_SEG_DIR = 'diarize-seg'
/** 嵌入模型目录名（单文件落盘 <dir>/model.onnx） */
export const SPEAKER_EMBED_DIR = 'speaker-embed'
/** 聚类阈值（numClusters=-1：阈值自决说话人数；sherpa 示例默认 0.5） */
export const DIARIZATION_THRESHOLD = 0.5

const DEFAULT_TIMEOUT_MS = 300_000

export interface DiarizationModels {
  /** 分段模型 *.onnx 绝对路径 */
  seg: string
  /** 说话人嵌入模型 *.onnx 绝对路径 */
  emb: string
}

export interface DiarizerStatus {
  available: boolean
  reason?: string
}

export interface SherpaDiarizer {
  /** 模型就绪状态（每次实时探测：模型可在 UI 下载/删除） */
  availability(): DiarizerStatus
  /** 对 16k 单声道 wav 做分离；返回 turn（speaker 为分离器原始编号，0 起） */
  diarize(wavPath: string, opts?: { signal?: AbortSignal }): Promise<SpeakerTurn[]>
  /** 终止 worker（应用退出/测试清理；下次调用会重新懒启动） */
  dispose(): void
}

export interface SherpaDiarizerDeps {
  /** 模型根目录（dev: resources/models；生产: userData/aurora/models） */
  modelsDir: string
  /** 测试注入：worker 工厂（默认 new Worker(workerPath)） */
  workerFactory?: SherpaAsrWorkerFactory
  /** 测试注入：worker 脚本路径（默认与 sherpa-asr.ts 同目录的 worker） */
  workerPath?: string
  /** 测试注入：init/单次 diarize 超时（默认 300s） */
  timeoutMs?: number
  /** 聚类阈值覆盖（默认 DIARIZATION_THRESHOLD） */
  threshold?: number
}

/** 目录内挑选 onnx：model.onnx 优先，其后首个 *.onnx；缺失返回 null */
function pickOnnx(dir: string): string | null {
  const preferred = join(dir, 'model.onnx')
  if (existsSync(preferred)) return preferred
  try {
    const match = readdirSync(dir).find((file) => file.toLowerCase().endsWith('.onnx'))
    return match === undefined ? null : join(dir, match)
  } catch {
    return null
  }
}

/**
 * 说话人分离模型激活判定：diarize-seg/ 与 speaker-embed/ 各含至少一个 *.onnx
 * （与 ModelManager kind=diarize 的激活口径一致）。未就绪返回 null。
 */
export function findDiarizationModels(modelsDir: string): DiarizationModels | null {
  const seg = pickOnnx(join(modelsDir, DIARIZE_SEG_DIR))
  if (seg === null) return null
  const emb = pickOnnx(join(modelsDir, SPEAKER_EMBED_DIR))
  if (emb === null) return null
  return { seg, emb }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** abort 判定（独立函数避免 TS 对 opts 属性做跨 await 窄化） */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted
}

/** 客户端侧 turn 结构防御（worker 已归一，仍兜底丢弃非法项） */
function parseTurns(raw: unknown): SpeakerTurn[] {
  if (!Array.isArray(raw)) return []
  const turns: SpeakerTurn[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const { start, end, speaker } = item as { start?: unknown; end?: unknown; speaker?: unknown }
    if (
      typeof start !== 'number' ||
      !Number.isFinite(start) ||
      typeof end !== 'number' ||
      !Number.isFinite(end) ||
      typeof speaker !== 'number' ||
      !Number.isFinite(speaker)
    ) {
      continue
    }
    turns.push({ start, end, speaker })
  }
  return turns
}

interface PendingRequest {
  resolve(turns: SpeakerTurn[]): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

interface ReadyWaiter {
  resolve(): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

/** worker 实例对应的模型配置（模型目录变化即换 worker） */
interface WorkerConfig {
  seg: string
  emb: string
  threshold: number
}

function configKeyOf(config: WorkerConfig): string {
  return `${config.seg}|${config.emb}|${String(config.threshold)}`
}

export function createSherpaDiarizer(deps: SherpaDiarizerDeps): SherpaDiarizer {
  const workerPath = deps.workerPath ?? defaultSherpaAsrWorkerPath()
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const threshold =
    typeof deps.threshold === 'number' && Number.isFinite(deps.threshold) && deps.threshold >= 0
      ? deps.threshold
      : DIARIZATION_THRESHOLD
  const factory: SherpaAsrWorkerFactory =
    deps.workerFactory ?? ((path) => new Worker(path) as unknown as SherpaAsrWorkerHandle)

  let worker: SherpaAsrWorkerHandle | null = null
  let ready = false
  let activeKey: string | null = null
  let nextId = 1
  const pending = new Map<number, PendingRequest>()
  let readyWaiter: ReadyWaiter | null = null
  /** 串行链：diarization 为同步 CPU 密集调用，同一时刻至多一个在途请求 */
  let chain: Promise<unknown> = Promise.resolve()

  function availability(): DiarizerStatus {
    if (findDiarizationModels(deps.modelsDir) !== null) return { available: true }
    return {
      available: false,
      reason: `diarization models missing: expected ${DIARIZE_SEG_DIR}/*.onnx and ${SPEAKER_EMBED_DIR}/*.onnx under ${deps.modelsDir}`
    }
  }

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
    const msg = message as { type?: unknown; id?: unknown; message?: unknown; turns?: unknown }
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
      entry.resolve(parseTurns(msg.turns))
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
        entry.reject(new Error(detail))
      } else {
        killWorker(detail)
      }
    }
  }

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
        spawned.postMessage({
          type: 'init',
          config: {
            diarization: {
              segmentationModel: config.seg,
              embeddingModel: config.emb,
              threshold: config.threshold
            }
          }
        })
      } catch (err) {
        killWorker(`${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`)
      }
    })
  }

  function ensureWorker(config: WorkerConfig): Promise<void> {
    const key = configKeyOf(config)
    if (worker !== null && ready && activeKey === key) return Promise.resolve()
    if (worker !== null) {
      killWorker(`${SHERPA_WORKER_FAILED}: config changed`)
    }
    return spawnWorker(config)
  }

  function requestDiarize(wavPath: string): Promise<SpeakerTurn[]> {
    const active = worker
    if (active === null) {
      return Promise.reject(new Error(`${SHERPA_WORKER_FAILED}: worker unavailable`))
    }
    const id = nextId++
    return new Promise<SpeakerTurn[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        killWorker(`${SHERPA_WORKER_FAILED}: timeout after ${timeoutMs}ms`)
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      try {
        active.postMessage({ type: 'diarize', id, wavPath, threshold })
      } catch (err) {
        killWorker(`${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`)
      }
    })
  }

  function runSerial<T>(job: () => Promise<T>): Promise<T> {
    const run = chain.then(job, job)
    chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  return {
    availability,
    async diarize(wavPath, opts) {
      const models = findDiarizationModels(deps.modelsDir)
      if (models === null) {
        throw new Error(
          `diarization model missing: expected ${DIARIZE_SEG_DIR}/*.onnx and ${SPEAKER_EMBED_DIR}/*.onnx`
        )
      }
      if (isAborted(opts?.signal)) throw new Error('canceled')
      return runSerial(async () => {
        if (isAborted(opts?.signal)) throw new Error('canceled')
        await ensureWorker({ seg: models.seg, emb: models.emb, threshold })
        const turns = await requestDiarize(wavPath)
        if (isAborted(opts?.signal)) throw new Error('canceled')
        return turns
      })
    },
    dispose() {
      killWorker(`${SHERPA_WORKER_FAILED}: disposed`)
    }
  }
}
