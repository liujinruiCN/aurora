import { spawn } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { MediaInfo } from '@shared/media'
import {
  MAX_TRIM_SEC,
  TOOLBOX_FORMATS,
  TOOLBOX_TASKS,
  type ToolboxFormat,
  type ToolboxOptions,
  type ToolboxRunInput
} from '@shared/toolbox'
import { createMediaService } from './media'

/**
 * 媒体工具箱服务（Plan 5 T1）：convert / extract / trim / loudnorm 四个
 * ffmpeg 任务，全部输出到 `<源目录>/aurora-toolbox/<base>[.<suffix>].<ext>`。
 *
 * 关键裁定：
 * - 目标格式以音频为焦点（mp3/m4a/wav/flac/ogg），不做视频转码；
 * - trim 先 `-c copy` 流拷贝（保容器），失败回退重编码 aac/m4a；
 * - loudnorm 单 pass（EBU R128，I=-16:TP=-1.5:LRA=11，计划自检 S4）；
 *   输出优先沿用源容器（当它是已知音频格式），否则回落 m4a；
 * - 进度经 `-progress pipe:1` 的 `out_time` 行解析，除以 probe 时长归一化；
 * - probe 复用 MediaService（同一 ffprobe 参数与解析口径）。
 */

export interface ToolboxServiceDeps {
  ffmpegBin: string
  ffprobeBin: string
  /** 测试注入：媒体探测（默认复用 MediaService，要求 ffmpeg/ffprobe 同目录） */
  probe?: (path: string) => Promise<MediaInfo>
}

export interface ToolboxRunContext {
  onProgress(progress: number): void
}

export interface ToolboxService {
  /** 执行一个任务；resolve 为输出文件绝对路径（失败抛错） */
  run(input: ToolboxRunInput, ctx: ToolboxRunContext): Promise<{ outputPath: string }>
}

/** 工具箱输出子目录名 */
export const TOOLBOX_OUT_DIR = 'aurora-toolbox'

/** loudnorm 滤镜参数（单 pass，S4 裁定） */
export const LOUDNORM_FILTER = 'loudnorm=I=-16:TP=-1.5:LRA=11'

interface FormatSpec {
  codec: string
  /** 有损格式的码率（无损为 null，不传 -b:a） */
  bitrate: string | null
}

const FORMAT_SPECS: Record<ToolboxFormat, FormatSpec> = {
  mp3: { codec: 'libmp3lame', bitrate: '192k' },
  m4a: { codec: 'aac', bitrate: '192k' },
  wav: { codec: 'pcm_s16le', bitrate: null },
  flac: { codec: 'flac', bitrate: null },
  ogg: { codec: 'libvorbis', bitrate: '192k' }
}

function isFormat(value: unknown): value is ToolboxFormat {
  return typeof value === 'string' && (TOOLBOX_FORMATS as readonly string[]).includes(value)
}

function extensionOf(path: string): string {
  return extname(path).slice(1).toLowerCase()
}

/** `<源目录>/aurora-toolbox/<base>.<suffix>.<ext>`（suffix 为 null 时省略该段） */
export function toolboxOutputPath(source: string, suffix: string | null, ext: string): string {
  const base = basename(source, extname(source))
  const name = suffix === null ? `${base}.${ext}` : `${base}.${suffix}.${ext}`
  return join(dirname(source), TOOLBOX_OUT_DIR, name)
}

/** 解析 ffmpeg -progress 的 out_time=HH:MM:SS[.frac]（秒） */
export function parseOutTime(line: string): number | null {
  const match = /^out_time=(-?\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(line.trim())
  if (!match) return null
  const sign = match[1]?.startsWith('-') === true ? -1 : 1
  const hours = Math.abs(Number(match[1]))
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  return sign * (hours * 3600 + minutes * 60 + seconds)
}

const FFMPEG_BASE_ARGS = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', '-v', 'error']

/** spawn ffmpeg 执行任务；进度由 stdout 的 out_time 行推进（总时长归一化） */
function runFfmpeg(
  exe: string,
  args: string[],
  totalSec: number,
  onProgress: (progress: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stderr = ''
    let buffered = ''
    let last = 0
    let settled = false

    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      child.kill()
      reject(err)
    }

    child.stdout.on('data', (chunk: Buffer) => {
      buffered += chunk.toString()
      const lines = buffered.split(/\r?\n/)
      buffered = lines.pop() ?? ''
      for (const line of lines) {
        const seconds = parseOutTime(line)
        if (seconds === null || totalSec <= 0) continue
        const ratio = Math.min(1, Math.max(0, seconds / totalSec))
        if (ratio > last) {
          last = ratio
          onProgress(ratio)
        }
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000)
    })
    child.on('error', fail)
    child.on('close', (code) => {
      if (settled) return
      settled = true
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg failed (${code ?? 'signal'}): ${stderr.trim()}`))
    })
  })
}

function assertTrimRange(options: ToolboxOptions): { startSec: number; endSec: number } {
  const start = options.startSec
  const end = options.endSec
  if (
    typeof start !== 'number' ||
    !Number.isFinite(start) ||
    typeof end !== 'number' ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= end ||
    end > MAX_TRIM_SEC
  ) {
    throw new Error('invalid trim range')
  }
  return { startSec: start, endSec: end }
}

function assertFormat(value: unknown): ToolboxFormat {
  if (!isFormat(value)) throw new Error('invalid target format')
  return value
}

export function createToolboxService(deps: ToolboxServiceDeps): ToolboxService {
  const ffmpeg = deps.ffmpegBin
  const probe = deps.probe ?? createMediaService(dirname(deps.ffprobeBin)).probe

  async function convert(
    source: string,
    options: ToolboxOptions,
    totalSec: number,
    ctx: ToolboxRunContext
  ): Promise<string> {
    const format = assertFormat(options.targetFormat)
    const spec = FORMAT_SPECS[format]
    const out = toolboxOutputPath(source, null, format)
    await mkdir(dirname(out), { recursive: true })
    const args = [...FFMPEG_BASE_ARGS, '-i', source, '-vn', '-c:a', spec.codec]
    if (spec.bitrate !== null) args.push('-b:a', spec.bitrate)
    args.push(out)
    await runFfmpeg(ffmpeg, args, totalSec, ctx.onProgress)
    ctx.onProgress(1)
    return out
  }

  async function extract(
    source: string,
    options: ToolboxOptions,
    totalSec: number,
    ctx: ToolboxRunContext
  ): Promise<string> {
    const format = assertFormat(options.targetFormat)
    const spec = FORMAT_SPECS[format]
    const out = toolboxOutputPath(source, 'audio', format)
    await mkdir(dirname(out), { recursive: true })
    const args = [...FFMPEG_BASE_ARGS, '-i', source, '-vn', '-c:a', spec.codec]
    if (spec.bitrate !== null) args.push('-b:a', spec.bitrate)
    args.push(out)
    await runFfmpeg(ffmpeg, args, totalSec, ctx.onProgress)
    ctx.onProgress(1)
    return out
  }

  async function trim(
    source: string,
    options: ToolboxOptions,
    ctx: ToolboxRunContext
  ): Promise<string> {
    const { startSec, endSec } = assertTrimRange(options)
    const span = endSec - startSec
    const sourceExt = extensionOf(source)

    // 首选流拷贝：保容器/编解码，速度最快
    if (sourceExt.length > 0) {
      const copyOut = toolboxOutputPath(source, 'trimmed', sourceExt)
      await mkdir(dirname(copyOut), { recursive: true })
      try {
        await runFfmpeg(
          ffmpeg,
          [
            ...FFMPEG_BASE_ARGS,
            '-ss', String(startSec),
            '-i', source,
            '-t', String(span),
            '-c', 'copy',
            copyOut
          ],
          span,
          ctx.onProgress
        )
        ctx.onProgress(1)
        return copyOut
      } catch {
        // 容器不支持裁剪流拷贝（如部分封装/编解码组合）→ 清理残留后回退重编码
        await rm(copyOut, { force: true })
      }
    }

    // 回退：音频重编码 aac → m4a（视频流丢弃）
    const out = toolboxOutputPath(source, 'trimmed', 'm4a')
    await mkdir(dirname(out), { recursive: true })
    await runFfmpeg(
      ffmpeg,
      [
        ...FFMPEG_BASE_ARGS,
        '-ss', String(startSec),
        '-i', source,
        '-t', String(span),
        '-vn',
        '-c:a', 'aac',
        '-b:a', '192k',
        out
      ],
      span,
      ctx.onProgress
    )
    ctx.onProgress(1)
    return out
  }

  async function loudnorm(
    source: string,
    totalSec: number,
    ctx: ToolboxRunContext
  ): Promise<string> {
    const sourceExt = extensionOf(source)
    const ext: ToolboxFormat = isFormat(sourceExt) ? sourceExt : 'm4a'
    const spec = FORMAT_SPECS[ext]
    const out = toolboxOutputPath(source, 'loudnorm', ext)
    await mkdir(dirname(out), { recursive: true })
    const args = [
      ...FFMPEG_BASE_ARGS,
      '-i', source,
      '-vn',
      '-af', LOUDNORM_FILTER,
      '-c:a', spec.codec
    ]
    if (spec.bitrate !== null) args.push('-b:a', spec.bitrate)
    args.push(out)
    await runFfmpeg(ffmpeg, args, totalSec, ctx.onProgress)
    ctx.onProgress(1)
    return out
  }

  async function run(
    input: ToolboxRunInput,
    ctx: ToolboxRunContext
  ): Promise<{ outputPath: string }> {
    if (!(TOOLBOX_TASKS as readonly string[]).includes(input.task)) {
      throw new Error('invalid toolbox task')
    }
    const info = await probe(input.path)
    const totalSec = Math.max(0.1, info.durationMs / 1000)
    let outputPath: string
    switch (input.task) {
      case 'convert':
        outputPath = await convert(input.path, input.options, totalSec, ctx)
        break
      case 'extract':
        outputPath = await extract(input.path, input.options, totalSec, ctx)
        break
      case 'trim':
        outputPath = await trim(input.path, input.options, ctx)
        break
      case 'loudnorm':
        outputPath = await loudnorm(input.path, totalSec, ctx)
        break
    }
    return { outputPath }
  }

  return { run }
}
