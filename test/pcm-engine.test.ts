// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createPcmEngine } from '../src/renderer/src/lib/playback/pcm-engine'
import type { PlaybackState } from '../src/renderer/src/lib/playback/types'
import type { MediaInfo } from '../src/shared/media'

const info: MediaInfo = {
  path: 'C:/x/a.ape', durationMs: 10000, hasAudio: true, hasVideo: false,
  audioCodec: null, container: 'ape', sampleRate: 44100, bitDepth: 16, engineHint: 'pcm'
}

function fakeCtx() {
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; buffer: unknown; playbackRate: { value: number }; onended: (() => void) | null; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = []
  const buffers: { length: number; duration: number; copyToChannel: ReturnType<typeof vi.fn<(data: Float32Array, channel: number, offset: number) => void>> }[] = []
  const gains: { gain: { value: number }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = []
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {}),
    suspend: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createGain: () => {
      const g = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }
      gains.push(g)
      return g
    },
    createBuffer: (ch: number, len: number, rate: number) => {
      const buf = {
        numberOfChannels: ch, length: len, sampleRate: rate, duration: len / rate,
        getChannelData: (i: number) => new Float32Array(len).fill(i === 0 ? 0.5 : 0.25),
        copyToChannel: vi.fn((_data: Float32Array, _channel: number, _offset: number) => {})
      }
      buffers.push(buf)
      return buf
    },
    createBufferSource: () => {
      const s = { start: vi.fn(), stop: vi.fn(), buffer: null as unknown, playbackRate: { value: 1 }, onended: null as (() => void) | null, connect: vi.fn(), disconnect: vi.fn() }
      sources.push(s)
      return s
    }
  }
  return { ctx: ctx as unknown as AudioContext, sources, buffers, gains }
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
  it('自然结束只发一次 { playing:false, ended:true }，位置恰好停在 duration', async () => {
    const { ctx, sources } = fakeCtx()
    const engine = createPcmEngine({ audioContext: ctx, decode })
    const states: PlaybackState[] = []
    engine.subscribe((s) => states.push({ ...s }))
    await engine.load({ path: info.path, url: '', info })
    await engine.play()
    const endedHandler = sources[0]!.onended
    expect(typeof endedHandler).toBe('function')
    ;(ctx as unknown as { currentTime: number }).currentTime = 10
    endedHandler!()
    expect(engine.getDuration()).toBeGreaterThan(0)
    expect(engine.getPosition()).toBe(engine.getDuration())
    expect(states).toEqual([{ playing: true, ended: false }, { playing: false, ended: true }])
    // 处理器已置空且状态已非 playing：再次触发也不再发任何状态
    expect(sources[0]!.onended).toBeNull()
    endedHandler!()
    expect(states).toHaveLength(2)
  })
  it('seek 重建 source 后旧 source 的 onended 被忽略', async () => {
    const { ctx, sources } = fakeCtx()
    const engine = createPcmEngine({ audioContext: ctx, decode })
    const states: PlaybackState[] = []
    engine.subscribe((s) => states.push({ ...s }))
    await engine.load({ path: info.path, url: '', info })
    await engine.play()
    const staleEnded = sources[0]!.onended
    expect(typeof staleEnded).toBe('function')
    engine.seek(3)
    expect(sources[0]!.stop).toHaveBeenCalled()
    expect(sources).toHaveLength(2)
    const before = states.length
    staleEnded!()
    expect(states).toHaveLength(before)
    expect(states.some((s) => s.ended)).toBe(false)
    // 播放态未被旧 onended 冻结：时钟推进位置从 seek 点继续前进
    expect(engine.getPosition()).toBeCloseTo(3)
    ;(ctx as unknown as { currentTime: number }).currentTime = 2
    expect(engine.getPosition()).toBeCloseTo(5)
  })
  it('解码交错立体声按声道拆分（L=+0.5 / R=-0.5）', async () => {
    const { ctx, buffers } = fakeCtx()
    const frames = 4
    const interleaved = new Float32Array(frames * 2)
    for (let i = 0; i < frames; i += 1) {
      interleaved[i * 2] = 0.5
      interleaved[i * 2 + 1] = -0.5
    }
    const stereoDecode = vi.fn(async () => ({ sampleRate: 48000, channels: 2, data: interleaved.buffer }))
    const engine = createPcmEngine({ audioContext: ctx, decode: stereoDecode })
    await engine.load({ path: info.path, url: '', info })
    const buffer = buffers[0]!
    const calls = buffer.copyToChannel.mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[0]![1]).toBe(0)
    expect(calls[1]![1]).toBe(1)
    expect(calls[0]![2]).toBe(0)
    expect(Array.from(calls[0]![0])).toEqual([0.5, 0.5, 0.5, 0.5])
    expect(Array.from(calls[1]![0])).toEqual([-0.5, -0.5, -0.5, -0.5])
  })
  it('setVolume 作用于共享 gain 节点，source 经 gain 输出而非直连 destination', async () => {
    const { ctx, sources, gains } = fakeCtx()
    const engine = createPcmEngine({ audioContext: ctx, decode })
    await engine.load({ path: info.path, url: '', info })
    await engine.play()
    expect(gains).toHaveLength(1)
    expect(sources[0]!.connect).toHaveBeenCalledWith(gains[0])
    engine.setVolume(0.3)
    expect(gains[0]!.gain.value).toBe(0.3)
  })
  it('F3 并发 load：慢的旧解码（A）最后返回也不覆盖新 load（B），只有一个 buffer 提交', async () => {
    const { ctx, buffers } = fakeCtx()
    let resolveA!: (value: { sampleRate: number; channels: number; data: ArrayBuffer }) => void
    const pendingA = new Promise<{ sampleRate: number; channels: number; data: ArrayBuffer }>(
      (res) => {
        resolveA = res
      }
    )
    // createBuffer 以 length / sampleRate 计算 duration：A=8000 帧 @1000Hz → 8s；B=5000 帧 → 5s
    const pcmA = { sampleRate: 1000, channels: 2, data: new ArrayBuffer(8000 * 2 * 4) }
    const pcmB = { sampleRate: 1000, channels: 2, data: new ArrayBuffer(5000 * 2 * 4) }
    const loadDecode = vi.fn().mockImplementationOnce(() => pendingA).mockResolvedValueOnce(pcmB)
    const engine = createPcmEngine({ audioContext: ctx, decode: loadDecode })

    const loadA = engine.load({ path: 'C:/x/a.ape', url: '', info })
    const loadB = engine.load({ path: 'C:/x/b.ape', url: '', info })
    await loadB
    expect(buffers).toHaveLength(1)
    expect(engine.getDuration()).toBeCloseTo(5)

    resolveA(pcmA)
    await expect(loadA).resolves.toBeUndefined() // 被取代的 load 静默结束
    expect(buffers).toHaveLength(1) // 旧解码结果未提交
    expect(engine.getDuration()).toBeCloseTo(5)
  })
})
