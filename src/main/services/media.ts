import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'
import { recommendEngine } from '@shared/engine-select'
import {
  DEFAULT_PEAKS_BUCKETS,
  type MediaInfo,
  type PcmResult,
  type PeaksResult
} from '@shared/media'

export interface MediaService {
  probe(path: string): Promise<MediaInfo>
  peaks(path: string, buckets?: number): Promise<PeaksResult>
  decodePcm(path: string, targetSampleRate: number): Promise<PcmResult>
}

/**
 * ffprobe 的 format.format_name 可能是逗号列表（如 mov,mp4,m4a,3gp,3g2,mj2），
 * recommendEngine 的 allowlist 只认单值容器，因此取首个 token 归一化。
 */
export function primaryContainer(formatName: string): string {
  return (formatName.split(',')[0] ?? '').trim().toLowerCase()
}

const PEAKS_SAMPLE_RATE = 8000
const MIN_BUCKETS = 8
const MAX_BUCKETS = 20000
const MIN_TARGET_RATE = 8000
const MAX_TARGET_RATE = 384000
const MAX_PCM_BYTES = 600 * 1024 * 1024

interface FfprobeStream {
  codec_type?: string
  codec_name?: string
  sample_rate?: string
  bits_per_raw_sample?: string
  bits_per_sample?: number
}

interface FfprobeOutput {
  format?: { format_name?: string; duration?: string }
  streams?: FfprobeStream[]
}

/** ffprobe 参数数组（禁 shell 字符串），返回 stdout JSON 文本 */
function runFfprobe(exe: string, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      exe,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
      { timeout: 30000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) reject(new Error(`ffprobe failed: ${err.message}`))
        else resolve(stdout)
      }
    )
  })
}

/** ffmpeg 参数数组（禁 shell 字符串）；流式收集 stdout，超过 maxBytes 立即终止子进程 */
function runFfmpegCapture(exe: string, args: string[], maxBytes?: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const chunks: Buffer[] = []
    let total = 0
    let stderr = ''
    let settled = false

    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      child.kill()
      reject(err)
    }

    child.stdout.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (maxBytes !== undefined && total > maxBytes) {
        fail(new Error('media too long for pcm engine'))
        return
      }
      chunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000)
    })
    child.on('error', fail)
    child.on('close', (code) => {
      if (settled) return
      settled = true
      if (code === 0) resolve(Buffer.concat(chunks))
      else reject(new Error(`ffmpeg failed (${code ?? 'signal'}): ${stderr.trim()}`))
    })
  })
}

/** 只取完整的 f32 采样字节，复制到独立 ArrayBuffer（Buffer 池内偏移不对齐，不能直接建视图） */
function toArrayBuffer(buf: Buffer): ArrayBuffer {
  const usable = buf.length - (buf.length % 4)
  const ab = new ArrayBuffer(usable)
  Buffer.from(ab).set(buf.subarray(0, usable))
  return ab
}

/** 分桶 RMS；max===0 时全 0，否则按全局 max 归一化到 0..1 */
function computePeaks(samples: Float32Array, buckets: number): number[] {
  const n = samples.length
  const out: number[] = []
  let max = 0
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor((b * n) / buckets)
    const end = Math.floor(((b + 1) * n) / buckets)
    let sum = 0
    for (let i = start; i < end; i++) {
      const x = samples[i] ?? 0
      sum += x * x
    }
    const count = end - start
    const rms = count > 0 ? Math.sqrt(sum / count) : 0
    out.push(rms)
    if (rms > max) max = rms
  }
  return max > 0 ? out.map((v) => v / max) : out
}

export function createMediaService(binsDir: string): MediaService {
  const ffmpeg = join(binsDir, 'ffmpeg.exe')
  const ffprobe = join(binsDir, 'ffprobe.exe')

  async function probe(path: string): Promise<MediaInfo> {
    const json = await runFfprobe(ffprobe, path)
    let parsed: FfprobeOutput
    try {
      parsed = JSON.parse(json) as FfprobeOutput
    } catch {
      throw new Error('cannot parse ffprobe output')
    }
    const format = parsed.format
    const durationSec = format?.duration ? Number.parseFloat(format.duration) : Number.NaN
    if (!Number.isFinite(durationSec)) throw new Error('cannot read duration')

    const streams = parsed.streams ?? []
    const audio = streams.find((s) => s.codec_type === 'audio')
    const codec = audio?.codec_name ?? ''
    const audioCodec = codec || null
    const container = primaryContainer(format?.format_name ?? '')

    const sampleRate = audio?.sample_rate ? Number.parseInt(audio.sample_rate, 10) : Number.NaN
    const bitDepthRaw = audio?.bits_per_raw_sample
      ? Number.parseInt(audio.bits_per_raw_sample, 10)
      : (audio?.bits_per_sample ?? 0)

    return {
      path,
      durationMs: Math.round(durationSec * 1000),
      hasAudio: audio !== undefined,
      hasVideo: streams.some((s) => s.codec_type === 'video'),
      audioCodec,
      container,
      sampleRate: Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : null,
      bitDepth: Number.isFinite(bitDepthRaw) && bitDepthRaw > 0 ? bitDepthRaw : null,
      engineHint: recommendEngine(container, audioCodec, () => 'probably')
    }
  }

  async function peaks(path: string, buckets = DEFAULT_PEAKS_BUCKETS): Promise<PeaksResult> {
    const count = Math.min(MAX_BUCKETS, Math.max(MIN_BUCKETS, Math.floor(buckets)))
    const raw = await runFfmpegCapture(ffmpeg, [
      '-v', 'error',
      '-i', path,
      '-vn',
      '-ac', '1',
      '-ar', String(PEAKS_SAMPLE_RATE),
      '-f', 'f32le',
      '-'
    ])
    const samples = new Float32Array(toArrayBuffer(raw))
    return {
      peaks: computePeaks(samples, count),
      durationMs: Math.round((samples.length / PEAKS_SAMPLE_RATE) * 1000)
    }
  }

  async function decodePcm(path: string, targetSampleRate: number): Promise<PcmResult> {
    const info = await probe(path)
    const rate = Math.min(
      MAX_TARGET_RATE,
      Math.max(MIN_TARGET_RATE, Math.round(targetSampleRate))
    )
    const args = ['-v', 'error', '-i', path, '-vn', '-ac', '2', '-ar', String(rate)]
    // 仅降采样走 soxr 高精度；升采样保持默认重采样器
    if (info.sampleRate !== null && rate < info.sampleRate) {
      args.push('-af', 'aresample=resampler=soxr:precision=28')
    }
    args.push('-f', 'f32le', '-')
    const raw = await runFfmpegCapture(ffmpeg, args, MAX_PCM_BYTES)
    return { sampleRate: rate, channels: 2, data: toArrayBuffer(raw) }
  }

  return { probe, peaks, decodePcm }
}
