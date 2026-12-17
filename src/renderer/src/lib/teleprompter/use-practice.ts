import { useEffect, useRef } from 'react'
import { usePlayerStore } from '../../state/player'

/** 播放中累计收听时长的采样间隔（毫秒）。 */
export const PRACTICE_TICK_MS = 100
/** 单次上报的最小累计收听时长（毫秒）：不足 3s 的零碎收听不上报。 */
export const PRACTICE_MIN_REPORT_MS = 3000

/**
 * 累计一次 tick 的收听时长：按倍速加权（tickMs * rate），封顶媒体总时长。
 * durationMs <= 0（未知时长）时不封顶。纯函数，便于单测。
 */
export function accumulate(listened: number, tickMs: number, rate: number, durationMs: number): number {
  const next = listened + tickMs * rate
  if (!(durationMs > 0)) return next
  return Math.min(next, durationMs)
}

interface PracticeSession {
  mediaPath: string | null
  durationMs: number
}

/**
 * 练习追踪（Plan 2 §5.7）：播放期间每 100ms 累计（倍速加权、封顶时长）；
 * 暂停时若已累计 ≥3s 则上报（不足阈值保留累计，继续听）；换媒体/卸载时结算。
 * 上报完成（service 判定 ≥80%）时置 store.practiceFlash，页面展示 3s 后自清。
 */
export function usePracticeTracker(): void {
  const mediaPath = usePlayerStore((state) => state.media?.path ?? null)
  const durationMs = usePlayerStore((state) => state.info?.durationMs ?? 0)
  const rate = usePlayerStore((state) => state.rate)
  const playing = usePlayerStore((state) => state.playing)

  const listenedRef = useRef(0)
  const sessionRef = useRef<PracticeSession>({ mediaPath: null, durationMs: 0 })
  const rateRef = useRef(rate)
  rateRef.current = rate

  /** 上报当前会话累计（≥阈值时）；dispose 场景无论是否上报都清零。 */
  const reportSession = (resetAlways: boolean): void => {
    const session = sessionRef.current
    const listened = listenedRef.current
    if (!session.mediaPath || session.durationMs <= 0 || listened < PRACTICE_MIN_REPORT_MS) {
      if (resetAlways) listenedRef.current = 0
      return
    }
    listenedRef.current = 0
    const mediaPathNow = session.mediaPath
    void window.aurora.practice
      .report({
        mediaPath: mediaPathNow,
        listenedMs: Math.round(listened),
        durationMs: session.durationMs
      })
      .then((record) => {
        if (record.completed) usePlayerStore.getState().flashPractice()
      })
      .catch((err: unknown) => console.error('practice report failed', err))
  }

  const reportRef = useRef(reportSession)
  reportRef.current = reportSession

  // 播放期间按 100ms tick 累计；rate 变化时重建 interval 读取最新倍速。
  useEffect(() => {
    if (!playing) return
    const id = setInterval(() => {
      const session = sessionRef.current
      listenedRef.current = accumulate(
        listenedRef.current,
        PRACTICE_TICK_MS,
        rateRef.current,
        session.durationMs
      )
    }, PRACTICE_TICK_MS)
    return () => clearInterval(id)
  }, [playing])

  // 暂停（playing true → false）结算；不足 3s 时保留累计供继续收听。
  const wasPlayingRef = useRef(false)
  useEffect(() => {
    if (wasPlayingRef.current && !playing) reportRef.current(false)
    wasPlayingRef.current = playing
  }, [playing])

  // 换媒体（含关闭回空态）结算旧会话并丢弃任何残余累计。
  useEffect(() => {
    const session = sessionRef.current
    if (mediaPath !== session.mediaPath) {
      reportRef.current(true)
      sessionRef.current = { mediaPath, durationMs: 0 }
    }
    if (mediaPath !== null && durationMs > 0) {
      sessionRef.current.durationMs = durationMs
    }
  }, [mediaPath, durationMs])

  // 卸载结算。
  useEffect(() => () => reportRef.current(true), [])
}
