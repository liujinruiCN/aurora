// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** 手动控制的 promise（F3 竞态测试用）。 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('usePlayerStore.openFile', () => {
  let info: {
    path: string
    durationMs: number
    hasAudio: boolean
    hasVideo: boolean
    audioCodec: string
    container: string
    sampleRate: number
    bitDepth: number | null
    engineHint: 'media'
  }

  beforeEach(() => {
    vi.resetModules()
    info = { path: 'C:/x/a.mp3', durationMs: 2000, hasAudio: true, hasVideo: false, audioCodec: 'mp3', container: 'mp3', sampleRate: 44100, bitDepth: null, engineHint: 'media' }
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
    const ok = await usePlayerStore.getState().openFile('C:/x/a.mp3')
    expect(ok).toBe(true)
    const s = usePlayerStore.getState()
    expect(s.info?.durationMs).toBe(2000)
    expect(s.peaks).toHaveLength(3)
    expect(s.clock).not.toBeNull()
    expect(s.error).toBeNull()
  })

  it('openFile 错误进入 error 状态', async () => {
    const { usePlayerStore } = await import('../src/renderer/src/state/player')
    ;(window.aurora.media.probe as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'))
    const ok = await usePlayerStore.getState().openFile('C:/x/bad.mp3')
    expect(ok).toBe(false)
    expect(usePlayerStore.getState().error).toContain('boom')
    expect(usePlayerStore.getState().loading).toBe(false)
  })

  it('F3 并发 openFile：慢的旧 probe（A）最后返回时不覆盖新结果（B），error 为 null', async () => {
    const { usePlayerStore } = await import('../src/renderer/src/state/player')
    // jsdom 的 canPlayType 恒为 '' → 走 PCM 引擎；给全局 AudioContext / decode 兜底桩，
    // 让 B 的 load 正常完成（只验证 openFile 竞态，不验证引擎失败路径）
    ;(globalThis as Record<string, unknown>)['AudioContext'] = class {
      sampleRate = 48000
      currentTime = 0
      destination = {}
      createBuffer = (ch: number, len: number, rate: number) => ({
        numberOfChannels: ch, length: len, sampleRate: rate, duration: len / rate, copyToChannel: () => {}
      })
      close = async () => {}
    }
    ;(window.aurora.media.decodePcm as ReturnType<typeof vi.fn>).mockResolvedValue({
      sampleRate: 48000,
      channels: 2,
      data: new ArrayBuffer(8)
    })
    const infoA = { ...info, path: 'C:/x/a.mp3' }
    const infoB = { ...info, path: 'C:/x/b.mp3' }
    const pendingA = deferred<typeof infoA>()
    const probe = window.aurora.media.probe as ReturnType<typeof vi.fn>
    probe.mockReset()
    probe.mockImplementationOnce(() => pendingA.promise) // call#1（A）延迟到测试末尾才 resolve
    probe.mockResolvedValueOnce(infoB) // call#2（B）立即返回不同路径

    const first = usePlayerStore.getState().openFile('C:/x/a.mp3')
    const second = usePlayerStore.getState().openFile('C:/x/b.mp3')
    await second
    pendingA.resolve(infoA)
    await first

    const s = usePlayerStore.getState()
    expect(s.info?.path).toBe('C:/x/b.mp3')
    expect(s.media?.path).toBe('C:/x/b.mp3')
    expect(s.error).toBeNull()
  })
})

describe('usePlayerStore.clearMedia', () => {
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

  it('装载媒体后 clearMedia：media/info/peaks/clock 清空，doc 保留', async () => {
    const { usePlayerStore } = await import('../src/renderer/src/state/player')
    const stem = {
      version: 1 as const,
      segments: [{ text: 'hello world', start: 0, end: 2, words: [] }]
    }
    await usePlayerStore.getState().openTranscript(stem)
    const ok = await usePlayerStore.getState().openFile('C:/x/a.mp3')
    expect(ok).toBe(true)
    expect(usePlayerStore.getState().media).not.toBeNull()

    usePlayerStore.getState().clearMedia()

    const s = usePlayerStore.getState()
    expect(s.media).toBeNull()
    expect(s.info).toBeNull()
    expect(s.peaks).toEqual([])
    expect(s.clock).toBeNull()
    expect(s.engineNote).toBeNull()
    expect(s.error).toBeNull()
    // 文稿不受影响（仅打开提词器/文本路径继续无媒体练习）
    expect(s.doc?.segments[0]?.text).toBe('hello world')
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
