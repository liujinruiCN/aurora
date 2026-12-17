/**
 * sherpa-onnx TTS worker（Plan 4 T6）：把原生 sherpa-onnx-node 的加载与推理移出主线程。
 *
 * 协议（对端实现见 tts-sherpa.ts）：
 *   主线程 → worker：{ type: 'init', modelDir } | { type: 'synth', id, text, speed }
 *   worker → 主线程：{ type: 'ready' } | { type: 'result', id, samples, sampleRate } | { type: 'error', id?, message }
 *
 * - sherpa-onnx-node 仅在 worker 内 require（原生模块加载/推理不阻塞主进程）；
 * - OfflineTts 单例：首次 init 时按 modelDir 的 vits 配置构建并缓存；
 * - synth 请求串行排队（OfflineTts.generate 为同步 CPU 密集，串行天然避免并发）；
 * - result.samples 以 Float32Array Transferable 回传（零拷贝，主进程负责 WAV 落盘）。
 */
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { parentPort } from 'node:worker_threads'

if (parentPort === null) {
  throw new Error('tts-sherpa-worker must be started as a worker thread')
}

// 相对 worker 文件解析 node_modules：源码（vitest）与 out/main 产物（electron-vite）
// 都位于项目内，向上级目录查找可命中同一份 sherpa-onnx-node。
const require = createRequire(import.meta.url)

const DEFAULT_SAMPLE_RATE = 22050

function errorMessage(err) {
  return err instanceof Error ? err.message : String(err)
}

/**
 * vits 配置：优先 model.onnx，其次首个 *.onnx；tokens.txt 必需，lexicon.txt 可选
 * （与主进程 findSherpaModelDir 的激活口径一致）。
 */
function resolveVits(modelDir) {
  const preferred = join(modelDir, 'model.onnx')
  let model = null
  if (existsSync(preferred)) {
    model = preferred
  } else {
    let entries = []
    try {
      entries = readdirSync(modelDir)
    } catch {
      entries = []
    }
    const match = entries.find((file) => file.toLowerCase().endsWith('.onnx'))
    if (match !== undefined) model = join(modelDir, match)
  }
  if (model === null) throw new Error(`sherpa tts model not found in ${modelDir}`)
  const tokens = join(modelDir, 'tokens.txt')
  if (!existsSync(tokens)) throw new Error(`sherpa tts tokens not found in ${modelDir}`)
  const lexicon = join(modelDir, 'lexicon.txt')
  return existsSync(lexicon) ? { model, tokens, lexicon } : { model, tokens }
}

let tts = null
let queue = Promise.resolve()

function init(modelDir) {
  if (tts !== null) return
  const sherpa = require('sherpa-onnx-node')
  tts = new sherpa.OfflineTts({
    model: { vits: resolveVits(modelDir) },
    numThreads: 1
  })
}

function synth(request) {
  const id = request.id
  try {
    if (tts === null) throw new Error('worker not initialized')
    const audio = tts.generate({
      text: request.text,
      sid: 0,
      speed: typeof request.speed === 'number' ? request.speed : 1
    })
    const sampleRate =
      typeof audio?.sampleRate === 'number' && audio.sampleRate > 0
        ? audio.sampleRate
        : DEFAULT_SAMPLE_RATE
    // 复制出紧凑 Float32Array，保证 transfer 的 buffer 恰好承载采样
    const samples = new Float32Array(audio?.samples ?? [])
    if (samples.length === 0) throw new Error('sherpa tts returned no audio')
    parentPort.postMessage({ type: 'result', id, samples, sampleRate }, [samples.buffer])
  } catch (err) {
    parentPort.postMessage({ type: 'error', id, message: errorMessage(err) })
  }
}

parentPort.on('message', (message) => {
  if (message === null || typeof message !== 'object') return
  if (message.type === 'init') {
    try {
      init(message.modelDir)
      parentPort.postMessage({ type: 'ready' })
    } catch (err) {
      // 无 id 的 error 表示 worker 整体不可用（init 失败），主进程据此终止并标记死亡
      parentPort.postMessage({ type: 'error', message: errorMessage(err) })
    }
    return
  }
  if (message.type === 'synth') {
    // 串行队列：前一个合成结束后才开始下一个（错误已就地回传，不会中断队列）
    queue = queue.then(() => synth(message))
  }
})
