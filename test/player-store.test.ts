// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('usePlayerStore.openFile', () => {
  beforeEach(() => {
    vi.resetModules()
    const info = { path: 'C:/x/a.mp3', durationMs: 2000, hasAudio: true, hasVideo: false, audioCodec: 'mp3', container: 'mp3', sampleRate: 44100, bitDepth: null, engineHint: 'media' }
    ;(globalThis as Record<string, unknown>)['window'] = {
      aurora: {
        media: {
          probe: vi.fn(async () => info),
          peaks: vi.fn(async () => ({ peaks: [0.1, 0.5, 1], durationMs: 2000 })),
          decodePcm: vi.fn()
        },
        app: { onOpenFile: vi.fn(() => () => {}) }
      },
      matchMedia: vi.fn(() => ({ matches: true, addEventListener: vi.fn() })),
      AudioContext: class { sampleRate = 48000; resume = async () => {}; createBuffer = () => ({}) as never; createBufferSource = () => ({}) as never; currentTime = 0; destination = {} as never; close = async () => {} }
    }
  })

  it('openFile 装载 info/peaks 并创建 clock', async () => {
    const { usePlayerStore } = await import('../src/renderer/src/state/player')
    await usePlayerStore.getState().openFile('C:/x/a.mp3')
    const s = usePlayerStore.getState()
    expect(s.info?.durationMs).toBe(2000)
    expect(s.peaks).toHaveLength(3)
    expect(s.clock).not.toBeNull()
    expect(s.error).toBeNull()
  })

  it('openFile 错误进入 error 状态', async () => {
    const { usePlayerStore } = await import('../src/renderer/src/state/player')
    ;(window.aurora.media.probe as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'))
    await usePlayerStore.getState().openFile('C:/x/bad.mp3')
    expect(usePlayerStore.getState().error).toContain('boom')
    expect(usePlayerStore.getState().loading).toBe(false)
  })
})
