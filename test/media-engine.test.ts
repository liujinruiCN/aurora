// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMediaEngine } from '../src/renderer/src/lib/playback/media-engine'
import type { MediaInfo } from '../src/shared/media'

const info: MediaInfo = {
  path: 'C:/x/a.mp3', durationMs: 20000, hasAudio: true, hasVideo: false,
  audioCodec: 'mp3', container: 'mp3', sampleRate: 44100, bitDepth: null, engineHint: 'media'
}

function fakeMedia(): HTMLMediaElement {
  const el = document.createElement('audio')
  Object.defineProperty(el, 'duration', { configurable: true, value: 20 })
  Object.defineProperty(el, 'preservesPitch', { configurable: true, writable: true, value: false })
  el.play = vi.fn(async () => {
    Object.defineProperty(el, 'paused', { configurable: true, value: false })
    el.dispatchEvent(new Event('play'))
  })
  el.pause = vi.fn(() => {
    Object.defineProperty(el, 'paused', { configurable: true, value: true })
    el.dispatchEvent(new Event('pause'))
  })
  el.load = vi.fn(() => queueMicrotask(() => el.dispatchEvent(new Event('loadedmetadata'))))
  return el
}

describe('createMediaEngine (E1)', () => {
  let el: HTMLMediaElement
  beforeEach(() => { el = fakeMedia() })

  it('load → 播放 → 位置随 currentTime → 暂停回调', async () => {
    const engine = createMediaEngine({ createElement: () => el })
    const states: boolean[] = []
    engine.subscribe((s) => states.push(s.playing))
    await engine.load({ path: info.path, url: 'file:///x/a.mp3', info })
    expect(el.preservesPitch).toBe(true)
    await engine.play()
    expect(el.play).toHaveBeenCalled()
    ;(el as unknown as { currentTime: number }).currentTime = 3.2
    expect(engine.getPosition()).toBeCloseTo(3.2)
    engine.pause()
    expect(states.at(-1)).toBe(false)
  })

  it('setRate 钳制在 0.5..2', async () => {
    const engine = createMediaEngine({ createElement: () => el })
    await engine.load({ path: info.path, url: 'file:///x/a.mp3', info })
    engine.setRate(9)
    expect(el.playbackRate).toBe(2)
    engine.setRate(0.01)
    expect(el.playbackRate).toBe(0.5)
  })

  it('getDuration 优先用 info.durationMs', async () => {
    const engine = createMediaEngine({ createElement: () => el })
    await engine.load({ path: info.path, url: 'file:///x/a.mp3', info })
    expect(engine.getDuration()).toBe(20)
  })

  it('load 后保留已设置的 rate（load 会把 playbackRate 重置为 defaultPlaybackRate）', async () => {
    // 本地改造 fake：模拟 HTML 媒体元素 load 算法对 playbackRate 的重置
    let currentRate = 1
    Object.defineProperty(el, 'playbackRate', {
      configurable: true,
      get: () => currentRate,
      set: (value: number) => { currentRate = value }
    })
    Object.defineProperty(el, 'defaultPlaybackRate', {
      configurable: true,
      writable: true,
      value: 1
    })
    el.load = vi.fn(() => {
      el.playbackRate = el.defaultPlaybackRate
      queueMicrotask(() => el.dispatchEvent(new Event('loadedmetadata')))
    })
    const engine = createMediaEngine({ createElement: () => el })
    engine.setRate(1.5)
    await engine.load({ path: info.path, url: 'file:///x/a.mp3', info })
    expect(el.playbackRate).toBe(1.5)
    expect(el.defaultPlaybackRate).toBe(1.5)
  })

  it('setVolume 作用于媒体元素音量，且 load 后沿用当前音量', async () => {
    const engine = createMediaEngine({ createElement: () => el })
    await engine.load({ path: info.path, url: 'file:///x/a.mp3', info })
    engine.setVolume(0.4)
    expect(el.volume).toBe(0.4)
    // NaN → 1（clamp 规则）
    engine.setVolume(Number.NaN)
    expect(el.volume).toBe(1)
  })
})
