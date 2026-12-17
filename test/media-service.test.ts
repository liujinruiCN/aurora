import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMediaService, primaryContainer } from '../src/main/services/media'

const bins = join(process.cwd(), 'resources', 'bin')
const hasBins = existsSync(join(bins, 'ffmpeg.exe'))
const tmp = join(process.cwd(), 'test', '.tmp-media')
const wav = join(tmp, 'sine.wav')
const mp4 = join(tmp, 'sine.mp4')

describe('primaryContainer', () => {
  it('取第一个逗号 token，trim + lowercase', () => {
    expect(primaryContainer('mov,mp4,m4a,3gp,3g2,mj2')).toBe('mov')
    expect(primaryContainer('wav')).toBe('wav')
    expect(primaryContainer('')).toBe('')
  })
})

describe.skipIf(!hasBins)('MediaService (real ffmpeg)', () => {
  beforeAll(() => {
    mkdirSync(tmp, { recursive: true })
    execFileSync(join(bins, 'ffmpeg.exe'), ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', wav], { stdio: 'ignore' })
    execFileSync(join(bins, 'ffmpeg.exe'), ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'aac', mp4], { stdio: 'ignore' })
  })
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))

  it('probe 返回时长/音频流/引擎初判', async () => {
    const svc = createMediaService(bins)
    const info = await svc.probe(wav)
    expect(info.durationMs).toBeGreaterThan(1800)
    expect(info.durationMs).toBeLessThan(2300)
    expect(info.hasAudio).toBe(true)
    expect(info.sampleRate).toBe(44100)
    expect(['media', 'pcm']).toContain(info.engineHint)
  })
  it('probe 归一化 mp4 容器为 mov 并判走 media 引擎', async () => {
    const svc = createMediaService(bins)
    const info = await svc.probe(mp4)
    expect(info.container).toBe('mov')
    expect(info.audioCodec).toBe('aac')
    expect(info.engineHint).toBe('media')
  })
  it('peaks 有指定桶数且值域 0..1', async () => {
    const svc = createMediaService(bins)
    const { peaks } = await svc.peaks(wav, 64)
    expect(peaks).toHaveLength(64)
    for (const p of peaks) { expect(p).toBeGreaterThanOrEqual(0); expect(p).toBeLessThanOrEqual(1) }
    expect(Math.max(...peaks)).toBeGreaterThan(0.1)
  })
  it('peaks 桶数钳制到 [8, 20000]', async () => {
    const svc = createMediaService(bins)
    const low = await svc.peaks(wav, 1)
    expect(low.peaks).toHaveLength(8)
    const high = await svc.peaks(wav, 100000)
    expect(high.peaks).toHaveLength(20000)
    for (const p of high.peaks) { expect(Number.isFinite(p)).toBe(true); expect(p).toBeGreaterThanOrEqual(0); expect(p).toBeLessThanOrEqual(1) }
  })
  it('decodePcm 输出 2 声道 f32 且长度符合时长', async () => {
    const svc = createMediaService(bins)
    const out = await svc.decodePcm(wav, 48000)
    expect(out.sampleRate).toBe(48000)
    expect(out.channels).toBe(2)
    const frames = out.data.byteLength / 4 / 2
    expect(frames / 48000).toBeGreaterThan(1.8)
  })
})
