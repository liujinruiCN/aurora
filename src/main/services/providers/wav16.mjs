/**
 * 16-bit PCM 单声道 WAV 解析（严格模式，零依赖共享模块）。
 *
 * 为什么是 `.mjs`（Plan 5 T5）：sherpa ASR 的 decode 已移入 `sherpa-asr-worker.mjs`
 * （worker_threads，原样 emit 到 out/main/，不经打包）。worker 是纯 JS，无法加载
 * `.ts`，因此解析器以 `.mjs` 形式共享：
 * - worker 相对 import（`./wav16.mjs`）；
 * - 单测直接 import 本文件（测试覆盖的即生产代码，而非副本）。
 * 类型声明见同目录 `wav16.d.mts`。
 *
 * 规则（Plan 4 T8 原 `sherpa-asr.ts` 内实现原样搬移）：
 * - 逐 chunk 扫描（允许 LIST/fact 等附加块）；
 * - 只接受 PCM 16-bit 单声道；立体声 / 浮点 / 24-bit 一律抛带 `sherpa asr wav:`
 *   前缀的明确错误（16k 单声道 wav 由 RecognitionService 的 ffmpeg 预处理保证，
 *   契约被破坏时报错而非静默降级）。
 */

/** wav 解析错误前缀（便于测试与日志定位） */
export const WAV_FORMAT_ERROR = 'sherpa asr wav'

/**
 * 解析 RIFF/WAVE（只支持 PCM 16-bit 单声道）。
 * @param {Buffer} buf 完整 wav 文件内容
 * @returns {{ sampleRate: number, samples: Float32Array, durationSeconds: number }}
 */
export function parseWav16Mono(buf) {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${WAV_FORMAT_ERROR}: not a RIFF/WAVE file`)
  }
  let fmt = null
  let data = null
  let offset = 12
  // chunk 头 8 字节（id + u32le size），数据按 size 前进并按偶数对齐
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      if (size < 16 || body + 16 > buf.length) throw new Error(`${WAV_FORMAT_ERROR}: truncated fmt chunk`)
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14)
      }
    } else if (id === 'data') {
      const end = Math.min(body + size, buf.length)
      data = buf.subarray(body, end)
    }
    offset = body + size + (size % 2)
  }
  if (fmt === null) throw new Error(`${WAV_FORMAT_ERROR}: missing fmt chunk`)
  if (data === null) throw new Error(`${WAV_FORMAT_ERROR}: missing data chunk`)
  if (fmt.channels !== 1) {
    throw new Error(`${WAV_FORMAT_ERROR}: must be mono (got ${fmt.channels} channels)`)
  }
  if (fmt.audioFormat === 3) {
    throw new Error(`${WAV_FORMAT_ERROR}: must be PCM 16-bit (got IEEE float)`)
  }
  if (fmt.audioFormat !== 1) {
    throw new Error(`${WAV_FORMAT_ERROR}: must be PCM 16-bit (got format ${fmt.audioFormat})`)
  }
  if (fmt.bitsPerSample !== 16) {
    throw new Error(`${WAV_FORMAT_ERROR}: must be PCM 16-bit (got ${fmt.bitsPerSample}-bit)`)
  }
  if (fmt.sampleRate <= 0) throw new Error(`${WAV_FORMAT_ERROR}: invalid sample rate`)
  const count = Math.floor(data.length / 2)
  // Buffer → Float32 逐采样复制（decode 需要紧排 Float32；块复制避免 subarray 视图悬垂）
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    samples[i] = (data.readInt16LE(i * 2) ?? 0) / 32768
  }
  return { sampleRate: fmt.sampleRate, samples, durationSeconds: count / fmt.sampleRate }
}
