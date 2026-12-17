/**
 * sherpa-onnx ASR worker（Plan 5 T5，R7）：把原生 decode 与 wav 解析移出主线程。
 *
 * 协议（对端实现见 sherpa-asr.ts）：
 *   主线程 → worker：{ type: 'init', config: { engine, modelDir, language } }
 *                    { type: 'recognize', id, wavPath }
 *   worker → 主线程：{ type: 'ready' }
 *                    { type: 'result', id, text, durationSec }
 *                    { type: 'error', id?, message }
 *
 * 语义：
 * - sherpa-onnx-node 仅在本文件 require（createRequire，源码/out/main 产物都能从
 *   项目 node_modules 命中）；主进程 createRequire 已移除（R7）；
 * - OfflineRecognizer 单例：init 时按 config（engine+modelDir+language）构建并缓存。
 *   worker 实例即一个 engine 配置；config 变化（典型为识别语言切换）由客户端换
 *   worker 重启（见 sherpa-asr.ts），不在 worker 内维护多识别器；
 * - recognize 串行排队（decode 为同步 CPU 调用），错误已就地回传不中断队列；
 * - wav 解析复用 ./wav16.mjs（与单测共享的严格 mono16 解析）；
 * - 结果文本很小，直接 postMessage（无需 transfer）；
 * - 加载/初始化失败 → 无 id 的 error 且消息带 `sherpa-worker-failed:` 前缀
 *   （客户端据此标记 worker 整体不可用）；单次识别失败 → 带 id 的 error（原样消息）。
 *
 * 本文件可被单测 import：parentPort 为 null（非 worker 线程）时只导出
 * buildSherpaAsrConfig 供配置形状断言，不做任何接线、不加载原生模块。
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

let recognizer = null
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

if (parentPort !== null) {
  parentPort.on('message', (message) => {
    if (message === null || typeof message !== 'object') return
    if (message.type === 'init') {
      try {
        init(message.config)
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
    }
  })
}
