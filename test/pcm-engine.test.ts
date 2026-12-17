// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createPcmEngine } from '../src/renderer/src/lib/playback/pcm-engine'
import type { MediaInfo } from '../src/shared/media'

const info: MediaInfo = {
  path: 'C:/x/a.ape', durationMs: 10000, hasAudio: true, hasVideo: false,
  audioCodec: null, container: 'ape', sampleRate: 44100, bitDepth: 16, engineHint: 'pcm'
}

function fakeCtx() {
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; buffer: unknown; playbackRate: { value: number }; onended: (() => void) | null }[] = []
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {}),
    suspend: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createBuffer: (ch: number, len: number, rate: number) => ({
      numberOfChannels: ch, length: len, sampleRate: rate, duration: len / rate,
      getChannelData: (i: number) => new Float32Array(len).fill(i === 0 ? 0.5 : 0.25),
      copyToChannel: vi.fn()
    }),
    createBufferSource: () => {
      const s = { start: vi.fn(), stop: vi.fn(), buffer: null as unknown, playbackRate: { value: 1 }, onended: null as (() => void) | null, connect: vi.fn(), disconnect: vi.fn() }
      sources.push(s)
      return s
    }
  }
  return { ctx: ctx as unknown as AudioContext, sources }
}

const decode = vi.fn(async () => ({ sampleRate: 48000, channels: 2, data: new ArrayBuffer(48000 * 2 * 4 * 10) }))

describe('createPcmEngine (E2)', () => {
  it('load 解码建 buffer，play 从 offset 起播，位置随时钟推进', async () => {
    const { ctx, sources } = fakeCtx()
    const engine = createPcmEngine({ audioContext: ctx, decode })
    await engine.load({ path: info.path, url: '', info })
    expect(decode).toHaveBeenCalledWith(info.path, 48000)
    await engine.play()
    expect(sources[0]!.start).toHaveBeenCalledWith(0, 0)
    ;(ctx as unknown as { currentTime: number }).currentTime = 2
    expect(engine.getPosition()).toBeCloseTo(2)
    engine.pause()
    const frozen = engine.getPosition()
    ;(ctx as unknown as { currentTime: number }).currentTime = 5
    expect(engine.getPosition()).toBeCloseTo(frozen)
  })
  it('setRate 重建 source 且位置连续', async () => {
    const { ctx, sources } = fakeCtx()
    const engine = createPcmEngine({ audioContext: ctx, decode })
    await engine.load({ path: info.path, url: '', info })
    await engine.play()
    ;(ctx as unknown as { currentTime: number }).currentTime = 1
    engine.setRate(1.5)
    expect(sources[0]!.stop).toHaveBeenCalled()
    expect(sources[1]!.playbackRate.value).toBe(1.5)
  })
  it('ratePitchNote 标记为 pcm-varispeed', async () => {
    const { ctx } = fakeCtx()
    const engine = createPcmEngine({ audioContext: ctx, decode })
    expect(engine.ratePitchNote).toBe('pcm-varispeed')
  })
})
