/**
 * sherpa-onnx ASR / 说话人分离 worker（Plan 5 T5 R7；Plan 6 T4 增 diarize）：
 * 把原生 decode / diarization 与 wav 解析移出主线程。
 *
 * 协议（对端实现见 sherpa-asr.ts / sherpa-diarize.ts）：
 *   主线程 → worker：{ type: 'init', config: { engine, modelDir, language } }   // ASR
 *                    { type: 'init', config: { diarization: { segmentationModel, embeddingModel, threshold } } }
 *                    { type: 'recognize', id, wavPath }
 *                    { type: 'diarize', id, wavPath, threshold? }
 *   worker → 主线程：{ type: 'ready' }
 *                    { type: 'result', id, text, durationSec }                // recognize
 *                    { type: 'result', id, turns }                            // diarize（SpeakerTurn[]）
 *                    { type: 'error', id?, message }
 *
 * 语义：
 * - sherpa-onnx-node 仅在本文件 require（createRequire，源码/out/main 产物都能从
 *   项目 node_modules 命中）；主进程 createRequire 已移除（R7）；
 * - OfflineRecognizer / OfflineSpeakerDiarization 各自单例：init 按 config 形状分流
 *   （含 config.diarization → 说话人分离；否则 ASR）。worker 实例即一个配置；
 * - recognize / diarize 串行排队（原生调用为同步 CPU 密集），错误已就地回传不中断队列；
 * - wav 解析复用 ./wav16.mjs（与单测共享的严格 mono16 解析）；
 * - 加载/初始化失败 → 无 id 的 error 且消息带 `sherpa-worker-failed:` 前缀
 *   （客户端据此标记 worker 整体不可用）；单次请求失败 → 带 id 的 error（原样消息）。
 *
 * 本文件可被单测 import：parentPort 为 null（非 worker 线程）时只导出
 * buildSherpaAsrConfig / buildDiarizationConfig 供配置形状断言，不做任何接线、
 * 不加载原生模块。
 */
import { existsSync, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { parentPort } from 'node:worker_threads'
import { parseWav16Mono } from './wav16.mjs'

const require = createRequire(import.meta.url)

/** worker 失败错误前缀（加载/初始化失败；与客户端 sherpa-asr.ts 中同名常量一致） */
export const SHERPA_WORKER_FAILED = 'sherpa-worker-failed'

/** SenseVoice 支持的语言集合（其余值收敛到 auto）；paraformer-zh 忽略 language */
const SENSEVOICE_LANGUAGES = new Set(['auto', 'zh', 'en', 'ja', 'ko', 'yue'])

const ENGINES = new Set(['sensevoice', 'paraformer-zh'])
const DEFAULT_SAMPLE_RATE = 16000
const DEFAULT_FEATURE_DIM = 80

function errorMessage(err) {
  return err instanceof Error ? err.message : String(err)
}

/**
 * 构造 OfflineRecognizer config（sherpa-onnx-node JSDoc/示例口径；Plan 4 T8 原实现搬移）：
 * - sensevoice：{ model, language, useInverseTextNormalization: 1 } + tokens；
 * - paraformer：{ paraformer: { model } } + tokens（语言固定中文，忽略 language）。
 * featConfig 16kHz / 80 维 mel；单线程 CPU（服务层单并发队列，无需多线程抢核）。
 * 单测直接 import 本函数断言形状（见 test/sherpa-asr-worker.test.ts）。
 */
export function buildSherpaAsrConfig(opts) {
  const sampleRate =
    typeof opts.sampleRate === 'number' && opts.sampleRate > 0 ? opts.sampleRate : DEFAULT_SAMPLE_RATE
  const language = SENSEVOICE_LANGUAGES.has(opts.language) ? opts.language : 'auto'
  const modelConfig =
    opts.engineId === 'sensevoice'
      ? {
          senseVoice: {
            model: opts.model.model,
            language,
            useInverseTextNormalization: 1
          },
          tokens: opts.model.tokens
        }
      : {
          paraformer: { model: opts.model.model },
          tokens: opts.model.tokens
        }
  return {
    featConfig: { sampleRate, featureDim: DEFAULT_FEATURE_DIM },
    modelConfig: {
      ...modelConfig,
      numThreads: 1,
      provider: 'cpu',
      debug: 0
    }
  }
}

/**
 * 目录内挑选主模型文件：int8 优先（体积小、CPU 快），其后 fp32，再退首个 *.onnx；
 * tokens.txt 必需（与主进程 findAsrModel 的激活口径一致）。
 */
function resolveModelFiles(modelDir) {
  const tokens = join(modelDir, 'tokens.txt')
  if (!existsSync(tokens)) throw new Error(`sherpa asr tokens not found in ${modelDir}`)
  let model = null
  for (const name of ['model.int8.onnx', 'model.onnx']) {
    const path = join(modelDir, name)
    if (existsSync(path)) {
      model = path
      break
    }
  }
  if (model === null) {
    let entries = []
    try {
      entries = readdirSync(modelDir)
    } catch {
      entries = []
    }
    const match = entries.find((file) => file.toLowerCase().endsWith('.onnx'))
    if (match !== undefined) model = join(modelDir, match)
  }
  if (model === null) throw new Error(`sherpa asr model not found in ${modelDir}`)
  return { model, tokens }
}

/** diarization 默认聚类阈值（sherpa-onnx 示例口径；numClusters=-1 由阈值自决说话人数） */
export const DIARIZATION_DEFAULT_THRESHOLD = 0.5
const DEFAULT_DIARIZATION_THREADS = 1

/**
 * 构造 OfflineSpeakerDiarization config（字段名以 sherpa-onnx-node@2.0.4 types.js 为准）：
 *   segmentation.{pyannote.model, numThreads, provider, debug}
 *   embedding.{model, numThreads, provider, debug}
 *   clustering.{numClusters:-1, threshold:0.5}
 * 单测直接 import 本函数断言形状（见 test/sherpa-diarize.test.ts）。
 */
export function buildDiarizationConfig(opts) {
  const threshold =
    typeof opts.threshold === 'number' && Number.isFinite(opts.threshold) && opts.threshold >= 0
      ? opts.threshold
      : DIARIZATION_DEFAULT_THRESHOLD
  return {
    segmentation: {
      pyannote: { model: opts.segmentationModel },
      numThreads: DEFAULT_DIARIZATION_THREADS,
      provider: 'cpu',
      debug: 0
    },
    embedding: {
      model: opts.embeddingModel,
      numThreads: DEFAULT_DIARIZATION_THREADS,
      provider: 'cpu',
      debug: 0
    },
    clustering: { numClusters: -1, threshold }
  }
}

let recognizer = null
let diarization = null
let queue = Promise.resolve()

/** init：校验 config → 解析模型文件 → require 原生模块 → 构建 OfflineRecognizer 单例 */
function init(config) {
  if (recognizer !== null) return
  const engine = config !== null && typeof config === 'object' ? config.engine : undefined
  if (!ENGINES.has(engine)) throw new Error(`unknown engine '${String(engine)}'`)
  const modelDir =
    typeof config.modelDir === 'string' && config.modelDir.length > 0 ? config.modelDir : ''
  if (modelDir.length === 0) throw new Error('init config.modelDir missing')
  const files = resolveModelFiles(modelDir)
  const sherpa = require('sherpa-onnx-node')
  recognizer = new sherpa.OfflineRecognizer(
    buildSherpaAsrConfig({
      engineId: engine,
      model: { dir: modelDir, model: files.model, tokens: files.tokens },
      language: typeof config.language === 'string' && config.language.length > 0 ? config.language : 'auto'
    })
  )
}

/** diarization init：与 recognizer 独立（同一 worker 内两个惰性单例） */
function initDiarization(config) {
  if (diarization !== null) return
  const segmentationModel =
    typeof config.segmentationModel === 'string' ? config.segmentationModel : ''
  const embeddingModel = typeof config.embeddingModel === 'string' ? config.embeddingModel : ''
  if (segmentationModel.length === 0) throw new Error('diarize config.segmentationModel missing')
  if (embeddingModel.length === 0) throw new Error('diarize config.embeddingModel missing')
  const sherpa = require('sherpa-onnx-node')
  diarization = new sherpa.OfflineSpeakerDiarization(
    buildDiarizationConfig({
      segmentationModel,
      embeddingModel,
      threshold: config.threshold
    })
  )
}

/** 单次识别：读 wav → 解析 → 整段 decode → 回传 {text, durationSec}（错误带 id 就地回传） */
async function recognize(request) {
  const id = request.id
  try {
    if (recognizer === null) throw new Error('worker not initialized')
    const wavPath = typeof request.wavPath === 'string' ? request.wavPath : ''
    if (wavPath.length === 0) throw new Error('recognize wavPath missing')
    const wav = parseWav16Mono(await readFile(wavPath))
    if (wav.samples.length === 0) {
      parentPort.postMessage({ type: 'result', id, text: '', durationSec: 0 })
      return
    }
    const stream = recognizer.createStream()
    stream.acceptWaveform({ samples: wav.samples, sampleRate: wav.sampleRate })
    recognizer.decode(stream)
    const result = recognizer.getResult(stream)
    const text = typeof result.text === 'string' ? result.text.trim() : ''
    parentPort.postMessage({ type: 'result', id, text, durationSec: wav.durationSeconds })
  } catch (err) {
    parentPort.postMessage({ type: 'error', id, message: errorMessage(err) })
  }
}

/** 有限数收敛（原生 turn 字段异常时回退 0，避免 NaN 进入时间轴） */
function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * 单次 diarize：读 wav → 解析 → OfflineSpeakerDiarization.process（同步）→ turns。
 * turn 形状（types.js SpeakerDiarizationSegment）：{ start, end, speaker }（秒；speaker 0 起）。
 * request.threshold 显式给定时经 setConfig 更新聚类阈值（不重建 handle）。
 */
async function diarize(request) {
  const id = request.id
  try {
    if (diarization === null) throw new Error('worker not initialized')
    const wavPath = typeof request.wavPath === 'string' ? request.wavPath : ''
    if (wavPath.length === 0) throw new Error('diarize wavPath missing')
    if (
      typeof request.threshold === 'number' &&
      Number.isFinite(request.threshold) &&
      request.threshold >= 0
    ) {
      diarization.setConfig({ clustering: { numClusters: -1, threshold: request.threshold } })
    }
    const wav = parseWav16Mono(await readFile(wavPath))
    if (wav.samples.length === 0) {
      parentPort.postMessage({ type: 'result', id, turns: [] })
      return
    }
    const raw = diarization.process(wav.samples)
    const turns = (Array.isArray(raw) ? raw : []).map((segment) => ({
      start: finiteNumber(segment.start),
      end: finiteNumber(segment.end),
      speaker: finiteNumber(segment.speaker)
    }))
    parentPort.postMessage({ type: 'result', id, turns })
  } catch (err) {
    parentPort.postMessage({ type: 'error', id, message: errorMessage(err) })
  }
}

if (parentPort !== null) {
  parentPort.on('message', (message) => {
    if (message === null || typeof message !== 'object') return
    if (message.type === 'init') {
      try {
        const config = message.config
        if (config !== null && typeof config === 'object' && config.diarization !== undefined) {
          initDiarization(config.diarization)
        } else {
          init(config)
        }
        parentPort.postMessage({ type: 'ready' })
      } catch (err) {
        // 无 id 的 error 表示 worker 整体不可用（加载失败），客户端据此终止并标记死亡
        parentPort.postMessage({
          type: 'error',
          message: `${SHERPA_WORKER_FAILED}: ${errorMessage(err)}`
        })
      }
      return
    }
    if (message.type === 'recognize') {
      // 串行队列：前一个识别结束后才开始下一个（错误已就地回传，不会中断队列）
      queue = queue.then(() => recognize(message)).catch(() => {})
      return
    }
    if (message.type === 'diarize') {
      queue = queue.then(() => diarize(message)).catch(() => {})
    }
  })
}
