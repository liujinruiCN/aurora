import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createToolboxService, type ToolboxService } from '../src/main/services/toolbox'
import { createMediaService } from '../src/main/services/media'

const bins = join(process.cwd(), 'resources', 'bin')
const ffmpeg = join(bins, 'ffmpeg.exe')
const ffprobe = join(bins, 'ffprobe.exe')
const hasBins = existsSync(ffmpeg)
const tmp = join(process.cwd(), 'test', '.tmp-toolbox')
const wav = join(tmp, 'sine.wav')
const video = join(tmp, 'clip.mp4')

/** 收集进度并断言值域 */
function collector(): { values: number[]; onProgress: (p: number) => void } {
  const values: number[] = []
  return { values, onProgress: (p) => values.push(p) }
}

describe.skipIf(!hasBins)('ToolboxService (real ffmpeg)', () => {
  let svc: ToolboxService
  let media: ReturnType<typeof createMediaService>

  beforeAll(() => {
    mkdirSync(tmp, { recursive: true })
    execFileSync(
      ffmpeg,
      ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', wav],
      { stdio: 'ignore' }
    )
    execFileSync(
      ffmpeg,
      [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=2',
        '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2',
        '-shortest',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        video
      ],
      { stdio: 'ignore' }
    )
    svc = createToolboxService({ ffmpegBin: ffmpeg, ffprobeBin: ffprobe })
    media = createMediaService(bins)
  })
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))

  it('convert wav→mp3：输出落在 aurora-toolbox 且可 probe，进度到 1', async () => {
    const progress = collector()
    const { outputPath } = await svc.run(
      { task: 'convert', path: wav, options: { targetFormat: 'mp3' } },
      { onProgress: progress.onProgress }
    )
    expect(outputPath).toBe(join(tmp, 'aurora-toolbox', 'sine.mp3'))
    expect(existsSync(outputPath)).toBe(true)
    const info = await media.probe(outputPath)
    expect(info.hasAudio).toBe(true)
    expect(info.audioCodec).toBe('mp3')
    expect(info.durationMs).toBeGreaterThan(2500)
    expect(info.durationMs).toBeLessThan(3500)
    expect(progress.values.at(-1)).toBe(1)
    expect(progress.values.every((p) => p >= 0 && p <= 1)).toBe(true)
  })

  it('extract：从 mp4 视频提取音轨为 wav（-vn），时长≈2s', async () => {
    const { outputPath } = await svc.run(
      { task: 'extract', path: video, options: { targetFormat: 'wav' } },
      { onProgress: () => undefined }
    )
    expect(outputPath).toBe(join(tmp, 'aurora-toolbox', 'clip.audio.wav'))
    expect(existsSync(outputPath)).toBe(true)
    const info = await media.probe(outputPath)
    expect(info.hasAudio).toBe(true)
    expect(info.hasVideo).toBe(false)
    expect(info.durationMs).toBeGreaterThan(1500)
    expect(info.durationMs).toBeLessThan(2800)
  })

  it('trim：时长≈请求区间（±0.3s），输出 .trimmed.<ext>', async () => {
    const { outputPath } = await svc.run(
      { task: 'trim', path: wav, options: { startSec: 0.5, endSec: 1.5 } },
      { onProgress: () => undefined }
    )
    expect(outputPath).toBe(join(tmp, 'aurora-toolbox', 'sine.trimmed.wav'))
    expect(existsSync(outputPath)).toBe(true)
    const info = await media.probe(outputPath)
    expect(Math.abs(info.durationMs / 1000 - 1)).toBeLessThanOrEqual(0.3)
  })

  it('loudnorm：wav 输出同名容器 .loudnorm.wav，可解码', async () => {
    const { outputPath } = await svc.run(
      { task: 'loudnorm', path: wav, options: {} },
      { onProgress: () => undefined }
    )
    expect(outputPath).toBe(join(tmp, 'aurora-toolbox', 'sine.loudnorm.wav'))
    expect(existsSync(outputPath)).toBe(true)
    const info = await media.probe(outputPath)
    expect(info.hasAudio).toBe(true)
    expect(info.durationMs).toBeGreaterThan(2500)
  })

  it('loudnorm：视频源回落 m4a 容器（-vn）', async () => {
    const { outputPath } = await svc.run(
      { task: 'loudnorm', path: video, options: {} },
      { onProgress: () => undefined }
    )
    expect(outputPath).toBe(join(tmp, 'aurora-toolbox', 'clip.loudnorm.m4a'))
    expect(existsSync(outputPath)).toBe(true)
    const info = await media.probe(outputPath)
    expect(info.hasAudio).toBe(true)
    expect(info.hasVideo).toBe(false)
  })

  it('服务层拒绝非法裁剪区间与未知目标格式', async () => {
    await expect(
      svc.run(
        { task: 'trim', path: wav, options: { startSec: 2, endSec: 1 } },
        { onProgress: () => undefined }
      )
    ).rejects.toThrow('invalid trim range')
    await expect(
      svc.run(
        { task: 'trim', path: wav, options: { startSec: 0, endSec: 86401 } },
        { onProgress: () => undefined }
      )
    ).rejects.toThrow('invalid trim range')
    await expect(
      svc.run(
        { task: 'convert', path: wav, options: { targetFormat: 'aiff' as never } },
        { onProgress: () => undefined }
      )
    ).rejects.toThrow('invalid target format')
    await expect(
      svc.run(
        { task: 'bogus' as never, path: wav, options: {} },
        { onProgress: () => undefined }
      )
    ).rejects.toThrow('invalid toolbox task')
  })
})
