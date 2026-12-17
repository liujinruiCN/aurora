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

describe('usePlayerStore.openTranscript', () => {
  beforeEach(() => {
    vi.resetModules()
    ;(globalThis as Record<string, unknown>)['window'] = {
      aurora: {
        media: { probe: vi.fn(), peaks: vi.fn(), decodePcm: vi.fn() },
        transcript: { read: vi.fn() },
        app: { onOpenFile: vi.fn(() => () => {}) }
      }
    }
  })

  it('读取失败时返回 false 并写入 error', async () => {
    const { usePlayerStore } = await import('../src/renderer/src/state/player')
    ;(window.aurora.transcript.read as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('read boom')
    )
    const ok = await usePlayerStore.getState().openTranscript('C:/x/missing.json')
    expect(ok).toBe(false)
    expect(usePlayerStore.getState().error).toContain('read boom')
    expect(usePlayerStore.getState().doc).toBeNull()
  })

  it('合法 JSON 转写返回 true 并装载 doc（含伪词）', async () => {
    const { usePlayerStore } = await import('../src/renderer/src/state/player')
    const text = JSON.stringify({
      version: 1,
      segments: [{ text: 'Hello world', start: 0, end: 2, words: [] }]
    })
    ;(window.aurora.transcript.read as ReturnType<typeof vi.fn>).mockResolvedValueOnce(text)
    const ok = await usePlayerStore.getState().openTranscript('C:/x/good.json')
    expect(ok).toBe(true)
    expect(usePlayerStore.getState().error).toBeNull()
    const doc = usePlayerStore.getState().doc
    expect(doc?.segments).toHaveLength(1)
    expect(doc?.segments[0]?.words.length).toBeGreaterThan(0)
    expect(doc?.segments[0]?.words[0]?.start).toBe(0)
  })
})
