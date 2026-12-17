/**
 * sherpa-onnx TTS worker（Plan 4 T6）：把原生 sherpa-onnx-node 的加载与推理移出主线程。
 *
 * 协议（对端实现见 tts-sherpa.ts）：
 *   主线程 → worker：{ type: 'init', modelDir } | { type: 'synth', id, text, speed, wavPath }
 *   worker → 主线程：{ type: 'ready' } | { type: 'result', id, wavPath, durationMs } | { type: 'error', id?, message }
 *
 * - sherpa-onnx-node 仅在 worker 内 require（原生模块加载/推理不阻塞主进程）；
 * - OfflineTts 单例：首次 init 时按 modelDir 的 vits 配置构建并缓存；
 * - synth 请求串行排队（OfflineTts.generate 为同步 CPU 密集，串行天然避免并发）；
 * - WAV 编码与落盘均在 worker 内完成（Electron 禁止 TypedArray 跨界），主进程只收回路径与时长。
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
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

function encodeWav16(samples, sampleRate) {
  const dataSize = samples.length * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    buffer.writeInt16LE(s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), 44 + i * 2)
  }
  return buffer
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
    const samples = new Float32Array(audio?.samples ?? [])
    if (samples.length === 0) throw new Error('sherpa tts returned no audio')
    // WAV 编码与落盘都在 worker 内完成：Electron 打包态禁止 worker↔main 传
    // TypedArray（"External buffers are not allowed"），故不跨界传采样数据。
    mkdirSync(dirname(request.wavPath), { recursive: true })
    writeFileSync(request.wavPath, encodeWav16(samples, sampleRate))
    const durationMs = Math.max(0, Math.round((samples.length / sampleRate) * 1000))
    parentPort.postMessage({ type: 'result', id, wavPath: request.wavPath, durationMs })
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
    queue = queue.then(() => synth(message)).catch(() => {})
  }
})
