import { describe, expect, it } from 'vitest'
import { createClock } from '../src/renderer/src/lib/playback/create-clock'
import type { MediaInfo } from '../src/shared/media'

const base = { path: 'p', url: 'u', durationMs: 1000, hasAudio: true, hasVideo: false, audioCodec: 'mp3', sampleRate: 44100, bitDepth: null } as const

describe('createClock', () => {
  it('媒体支持 → media 引擎', () => {
    const clock = createClock({
      info: { ...base, container: 'mp3', engineHint: 'media' } as MediaInfo,
      canPlayType: () => 'probably',
      pcm: { decode: async () => ({ sampleRate: 48000, channels: 2, data: new ArrayBuffer(8) }) }
    })
    expect(clock.engine).toBe('media')
  })
  it('异域容器 → pcm 引擎', () => {
    const clock = createClock({
      info: { ...base, container: 'ape', audioCodec: null, engineHint: 'pcm' } as MediaInfo,
      canPlayType: () => 'probably',
      pcm: { decode: async () => ({ sampleRate: 48000, channels: 2, data: new ArrayBuffer(8) }) }
    })
    expect(clock.engine).toBe('pcm')
  })
})
