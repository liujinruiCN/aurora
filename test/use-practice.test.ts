// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { MediaInfo } from '../src/shared/media'
import type { PracticeReportInput } from '../src/shared/practice'
import {
  accumulate,
  initialPracticeState,
  practiceReducer,
  PRACTICE_MIN_REPORT_MS,
  PRACTICE_TICK_MS,
  usePracticeTracker,
  type PracticeEvent,
  type PracticeState
} from '../src/renderer/src/lib/teleprompter/use-practice'
import { usePlayerStore } from '../src/renderer/src/state/player'

describe('accumulate', () => {
  it('按倍速加权累加并封顶时长', () => {
    expect(accumulate(0, 100, 1.5, 10000)).toBe(150)
    expect(accumulate(9950, 100, 1, 10000)).toBe(10000)
  })

  it('未知时长（<=0）不封顶，仍按倍速累加', () => {
    expect(accumulate(500, 100, 2, 0)).toBe(700)
  })
})

/** 按 100ms tick 推进 reducer，收集所有上报（模拟播放段；“暂停”= 停发 tick）。 */
function runTicks(
  state: PracticeState,
  durationMs: number,
  rate = 1
): { state: PracticeState; reports: PracticeReportInput[] } {
  const reports: PracticeReportInput[] = []
  for (let t = 0; t < durationMs; t += PRACTICE_TICK_MS) {
    const result = practiceReducer(state, { type: 'tick', tickMs: PRACTICE_TICK_MS, rate })
    state = result.state
    if (result.report) reports.push(result.report)
  }
  return { state, reports }
}

const mediaEvent = (mediaPath: string | null, durationMs: number): PracticeEvent => ({
  type: 'media',
  mediaPath,
  durationMs
})

describe('practiceReducer（累计上报策略）', () => {
  it('多段播放（4s → 暂停 → 3s → 暂停 → 1.5s → 继续听）只上送一次完成记录且无 partial', () => {
    let state = practiceReducer(initialPracticeState, mediaEvent('C:/x/a.wav', 10000)).state
    const reports: PracticeReportInput[] = []

    let run = runTicks(state, 4000) // 播放 4s
    state = run.state
    reports.push(...run.reports)
    // 暂停：不发 tick，也不产生任何上报/清零
    run = runTicks(state, 3000) // 播放 3s
    state = run.state
    reports.push(...run.reports)
    run = runTicks(state, 1500) // 播放 1.5s：累计在 8.0s 处跨过 80%
    state = run.state
    reports.push(...run.reports)

    expect(reports).toHaveLength(1)
    const report = reports[0]!
    expect(report.mediaPath).toBe('C:/x/a.wav')
    expect(report.durationMs).toBe(10000)
    expect(report.listenedMs).toBeGreaterThanOrEqual(8000)
    // service 的完成判定口径：listened / duration ≥ 0.8
    expect(report.listenedMs / report.durationMs).toBeGreaterThanOrEqual(0.8)
    expect(state.completedReported).toBe(true)

    // 完成后继续听：继续累计并封顶，不重复上报
    run = runTicks(state, 3000)
    state = run.state
    reports.push(...run.reports)
    expect(reports).toHaveLength(1)
    expect(state.cumulativeMs).toBe(10000)

    // 完成后切换到新媒体：不上送 partial（本会话已上报完成）
    const switched = practiceReducer(state, mediaEvent('C:/x/b.wav', 5000))
    expect(switched.report).toBeUndefined()
    expect(switched.state).toEqual({
      mediaPath: 'C:/x/b.wav',
      durationMs: 5000,
      cumulativeMs: 0,
      completedReported: false
    })
  })

  it('换媒体：≥3s 未完成会话上送一次 partial 并重置累计；不足 3s 静默丢弃', () => {
    let state = practiceReducer(initialPracticeState, mediaEvent('C:/x/a.wav', 20000)).state
    let run = runTicks(state, 4000)
    state = run.state
    expect(run.reports).toHaveLength(0)

    const switched = practiceReducer(state, mediaEvent('C:/x/b.wav', 15000))
    expect(switched.report).toEqual({
      mediaPath: 'C:/x/a.wav',
      listenedMs: 4000,
      durationMs: 20000
    })
    expect(switched.state).toEqual({
      mediaPath: 'C:/x/b.wav',
      durationMs: 15000,
      cumulativeMs: 0,
      completedReported: false
    })

    // 新会话从 0 重新累计（若未重置，下一次切走会带着旧累计）
    run = runTicks(switched.state, 2000)
    const again = practiceReducer(run.state, mediaEvent('C:/x/c.wav', 8000))
    expect(again.report).toBeUndefined() // b 会话仅 2s < 3s
    expect(again.state.cumulativeMs).toBe(0)

    // 不足阈值的 a 类会话切换（2500ms）也不上报
    let short = practiceReducer(initialPracticeState, mediaEvent('C:/x/short.wav', 9000)).state
    short = runTicks(short, PRACTICE_MIN_REPORT_MS - 500).state
    const shortSwitch = practiceReducer(short, mediaEvent(null, 0))
    expect(shortSwitch.report).toBeUndefined()
    expect(shortSwitch.state.mediaPath).toBeNull()
  })

  it('卸载（dispose）：≥3s 未完成上送一次 partial 并复位；已完成后卸载不再上报', () => {
    let state = practiceReducer(initialPracticeState, mediaEvent('C:/x/a.wav', 10000)).state
    state = runTicks(state, 3500).state
    const disposed = practiceReducer(state, { type: 'dispose' })
    expect(disposed.report).toEqual({ mediaPath: 'C:/x/a.wav', listenedMs: 3500, durationMs: 10000 })
    expect(disposed.state).toEqual(initialPracticeState)

    let completed = practiceReducer(initialPracticeState, mediaEvent('C:/x/a.wav', 10000)).state
    completed = runTicks(completed, 9000).state
    expect(completed.completedReported).toBe(true)
    expect(practiceReducer(completed, { type: 'dispose' }).report).toBeUndefined()
  })

  it('时长晚到（0 → 10000）：累计补齐判定，跨过 80% 补发一次完成记录', () => {
    let state = practiceReducer(initialPracticeState, mediaEvent('C:/x/a.wav', 0)).state
    state = runTicks(state, 9000).state // 未知时长不封顶
    expect(state.completedReported).toBe(false)

    const updated = practiceReducer(state, mediaEvent('C:/x/a.wav', 10000))
    expect(updated.report?.listenedMs).toBe(9000)
    expect(updated.report?.durationMs).toBe(10000)
    expect(updated.state.completedReported).toBe(true)
    // 累计被 clamp 到真实时长
    expect(updated.state.cumulativeMs).toBe(9000)
  })
})

/** 钩子级集成：真实 store + fake timers，验证 tick 接线与“一次上报”端到端。 */
function mkInfo(path: string, durationMs: number): MediaInfo {
  return {
    path,
    durationMs,
    hasAudio: true,
    hasVideo: false,
    audioCodec: 'pcm_s16le',
    container: 'wav',
    sampleRate: 44100,
    bitDepth: 16,
    engineHint: 'media'
  }
}

describe('usePracticeTracker（hook 接线）', () => {
  let report: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    report = vi.fn(async (input: PracticeReportInput) => ({
      id: 'record-1',
      mediaPath: input.mediaPath,
      startedAt: '2026-12-18T00:00:00.000Z',
      listenedMs: input.listenedMs,
      durationMs: input.durationMs,
      completed: input.durationMs > 0 && input.listenedMs / input.durationMs >= 0.8
    }))
    ;(globalThis as Record<string, unknown>)['window'] = {
      aurora: { practice: { report } },
      matchMedia: vi.fn(() => ({ matches: true, addEventListener: vi.fn() }))
    }
    usePlayerStore.setState({
      info: null,
      playing: false,
      rate: 1,
      practiceFlash: false,
      error: null
    })
  })

  const playFor = async (ms: number): Promise<void> => {
    act(() => {
      usePlayerStore.setState({ playing: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
    act(() => {
      usePlayerStore.setState({ playing: false })
    })
  }

  it('多段播放（4s → 暂停 → 3s → 暂停 → 1.5s → 继续听）：恰好一次完成上报（listenedMs ≥ 8000）', async () => {
    usePlayerStore.setState({ info: mkInfo('C:/x/a.wav', 10000) })
    const { unmount } = renderHook(() => usePracticeTracker())

    await playFor(4000)
    await playFor(3000)
    await playFor(1500)
    await playFor(3000) // 继续听，封顶 10s

    expect(report).toHaveBeenCalledTimes(1)
    const input = report.mock.calls[0]![0] as PracticeReportInput
    expect(input.mediaPath).toBe('C:/x/a.wav')
    expect(input.durationMs).toBe(10000)
    expect(input.listenedMs).toBeGreaterThanOrEqual(8000)
    expect(input.listenedMs / input.durationMs).toBeGreaterThanOrEqual(0.8)

    act(() => {
      unmount()
    })
    expect(report).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('换媒体：≥3s 部分收听 flush 一次 partial（completed 语义 false），新会话累计重置', async () => {
    usePlayerStore.setState({ info: mkInfo('C:/x/a.wav', 20000) })
    const { unmount } = renderHook(() => usePracticeTracker())

    await playFor(4000)
    act(() => {
      usePlayerStore.setState({ info: mkInfo('C:/x/b.wav', 15000) })
    })

    expect(report).toHaveBeenCalledTimes(1)
    const partial = report.mock.calls[0]![0] as PracticeReportInput
    expect(partial).toEqual({ mediaPath: 'C:/x/a.wav', listenedMs: 4000, durationMs: 20000 })
    // service 会把 4000/20000 记为未完成
    expect(partial.listenedMs / partial.durationMs).toBeLessThan(0.8)

    // 新会话只听了 1s（未重置的话会是 5s → 卸载时误报 partial）
    await playFor(1000)
    act(() => {
      unmount()
    })
    expect(report).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
})
