import { useEffect, useRef } from 'react'
import { PRACTICE_COMPLETE_RATIO, type PracticeReportInput } from '@shared/practice'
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

/** 单个媒体会话的累计状态（按 mediaPath 键控；换媒体即重置）。 */
export interface PracticeState {
  mediaPath: string | null
  durationMs: number
  /** 会话内累计收听（毫秒，封顶 durationMs） */
  cumulativeMs: number
  /** 本会话已完成上报（≥80%）——之后不再重复完成上报，切走时也不再发 partial。 */
  completedReported: boolean
}

export const initialPracticeState: PracticeState = {
  mediaPath: null,
  durationMs: 0,
  cumulativeMs: 0,
  completedReported: false
}

export type PracticeEvent =
  | { type: 'tick'; tickMs: number; rate: number }
  | { type: 'media'; mediaPath: string | null; durationMs: number }
  | { type: 'dispose' }

export interface PracticeReducerResult {
  state: PracticeState
  /** 本次事件要上送的至多一条记录（完成或 partial） */
  report?: PracticeReportInput
}

/** 累计 ≥80% 且本会话未上报过完成 → 产出完成上报。 */
function completionReport(state: PracticeState): PracticeReportInput | null {
  if (state.mediaPath === null || state.completedReported) return null
  if (!(state.durationMs > 0)) return null
  if (state.cumulativeMs < state.durationMs * PRACTICE_COMPLETE_RATIO) return null
  return {
    mediaPath: state.mediaPath,
    listenedMs: Math.round(state.cumulativeMs),
    durationMs: state.durationMs
  }
}

/** 会话离开（换媒体/卸载）且累计 ≥3s、未上报完成 → 产出 partial 上报。 */
function partialReport(state: PracticeState): PracticeReportInput | null {
  if (state.mediaPath === null || state.completedReported) return null
  if (!(state.durationMs > 0)) return null
  if (state.cumulativeMs < PRACTICE_MIN_REPORT_MS) return null
  return {
    mediaPath: state.mediaPath,
    listenedMs: Math.round(state.cumulativeMs),
    durationMs: state.durationMs
  }
}

/**
 * 练习上报策略（Plan 2 §5.7 的累计口径），纯 reducer 便于单测：
 * - tick：播放中累计（倍速加权、封顶时长）；累计跨过 ≥80% 时上送一次完成记录并标记，
 *   之后继续累计（封顶）但不再重复上报。
 * - media：路径变化 → 旧会话若 ≥3s 且未完成则上送一次 partial，然后按新路径重置累计；
 *   同路径时长后到 → 更新时长（累计 clamp 到时长）并补一次完成判定。
 * - dispose：卸载时按 media 切换同规则结算 partial，状态复位。
 * 暂停不再结算/清零（校准、编辑时暂停是常态，累计必须跨暂停保留）。
 */
export function practiceReducer(state: PracticeState, event: PracticeEvent): PracticeReducerResult {
  switch (event.type) {
    case 'tick': {
      if (state.mediaPath === null) return { state }
      const next: PracticeState = {
        ...state,
        cumulativeMs: accumulate(state.cumulativeMs, event.tickMs, event.rate, state.durationMs)
      }
      const report = completionReport(next)
      if (report) {
        next.completedReported = true
        return { state: next, report }
      }
      return { state: next }
    }
    case 'media': {
      if (event.mediaPath !== state.mediaPath) {
        const report = partialReport(state)
        return {
          state: {
            mediaPath: event.mediaPath,
            durationMs: event.durationMs > 0 ? event.durationMs : 0,
            cumulativeMs: 0,
            completedReported: false
          },
          report: report ?? undefined
        }
      }
      // 同一媒体：时长可能晚到（info.durationMs 先 0 后有值）
      if (event.durationMs > 0 && event.durationMs !== state.durationMs) {
        const next: PracticeState = {
          ...state,
          durationMs: event.durationMs,
          cumulativeMs: Math.min(state.cumulativeMs, event.durationMs)
        }
        const report = completionReport(next)
        if (report) {
          next.completedReported = true
          return { state: next, report }
        }
        return { state: next }
      }
      return { state }
    }
    case 'dispose': {
      return { state: initialPracticeState, report: partialReport(state) ?? undefined }
    }
  }
}

/**
 * 练习追踪（Plan 2 §5.7，F2 累计口径）：播放期间每 100ms tick 累计；
 * 累计 ≥80% 上送一次完成（并置 practiceFlash 3s）；换媒体/卸载时 ≥3s 未完成上送一次 partial。
 * 暂停既不结算也不清零——累计跨暂停保留，完成判定以累计为准。
 */
export function usePracticeTracker(): void {
  const mediaPath = usePlayerStore((state) => state.info?.path ?? null)
  const durationMs = usePlayerStore((state) => state.info?.durationMs ?? 0)
  const rate = usePlayerStore((state) => state.rate)
  const playing = usePlayerStore((state) => state.playing)

  const stateRef = useRef<PracticeState>(initialPracticeState)
  const rateRef = useRef(rate)
  rateRef.current = rate

  const dispatch = (event: PracticeEvent): void => {
    const { state, report } = practiceReducer(stateRef.current, event)
    stateRef.current = state
    if (!report) return
    void window.aurora.practice
      .report(report)
      .then((record) => {
        if (record.completed) usePlayerStore.getState().flashPractice()
      })
      .catch((err: unknown) => console.error('practice report failed', err))
  }
  // effect 里经 ref 调用，始终使用最新闭包（store/API 引用稳定，防未来改动引入 stale）
  const dispatchRef = useRef(dispatch)
  dispatchRef.current = dispatch

  // 播放期间按 100ms tick 累计；rate 变化时重建 interval 读取最新倍速。
  useEffect(() => {
    if (!playing) return
    const id = setInterval(() => {
      dispatchRef.current({ type: 'tick', tickMs: PRACTICE_TICK_MS, rate: rateRef.current })
    }, PRACTICE_TICK_MS)
    return () => clearInterval(id)
  }, [playing])

  // 换媒体（含关闭回空态）结算旧会话并向新路径重置；duration 后到也走这里。
  useEffect(() => {
    dispatchRef.current({ type: 'media', mediaPath, durationMs })
  }, [mediaPath, durationMs])

  // 卸载结算（≥3s 未完成 → 一次 partial）。
  useEffect(() => () => dispatchRef.current({ type: 'dispose' }), [])
}
