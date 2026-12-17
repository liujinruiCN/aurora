import { useEffect, useMemo, useRef } from 'react'
import type { TranscriptDoc } from '@shared/transcript'
import type { ActiveWordState } from '../../lib/teleprompter/active'
import { computeActive, flattenDoc } from '../../lib/teleprompter/active'
import { KaraokeWordSpans, useWordPainter } from './karaoke-text'

export interface ScrollModeProps {
  doc: TranscriptDoc
  offsetMs: number
  getPosition: () => number
  fontSize: number
  playing?: boolean
  /** 滚动速度倍率（0.5–2），乘在每帧 lerp 系数上。 */
  scrollSpeed: number
  /** 滚轮/触摸手动接管时回调（可选）。 */
  onManualScroll?: () => void
  /** 词编辑选中项（全局词索引）；仅暂停时由 Stage 写入。 */
  selectedWordIndex?: number | null
  /** 词点击回调（暂停时命中，播放中由 Stage 忽略）。 */
  onWordClick?: (wordIndex: number) => void
}

/** 手动滚轮/触摸输入后暂停自动跟随的时长。 */
const MANUAL_PAUSE_MS = 3000
/** 当前词目标高度：容器 40% 处。 */
const TARGET_RATIO = 0.4
/** 每帧向目标收敛的基础插值系数。 */
const LERP = 0.15

/**
 * 滚动模式（Plan 2 §5.3）：全量段落渲染 + 播放时 rAF 把当前词平滑带到容器 40% 高度。
 * 滚轮/触摸立即接管（manualUntil = now + 3s），倒计时内不动程序滚动。
 */
export function ScrollMode({
  doc,
  offsetMs,
  getPosition,
  fontSize,
  playing = false,
  scrollSpeed,
  onManualScroll,
  selectedWordIndex = null,
  onWordClick
}: ScrollModeProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const getPositionRef = useRef(getPosition)
  getPositionRef.current = getPosition
  const livePropsRef = useRef({ doc, offsetMs })
  livePropsRef.current = { doc, offsetMs }
  const scrollSpeedRef = useRef(scrollSpeed)
  scrollSpeedRef.current = scrollSpeed
  const onManualScrollRef = useRef(onManualScroll)
  onManualScrollRef.current = onManualScroll
  const manualUntilRef = useRef(0)

  const flat = useMemo(() => flattenDoc(doc), [doc])

  // 渲染期按当前播放位置算一次：暂停/初次挂载即呈现正确词状态
  const active = computeActive(doc, offsetMs, getPosition())

  // 滚轮/触摸输入 → 手动接管标记 + 回调；3 秒内 rAF 不写 scrollTop
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const takeOver = (): void => {
      manualUntilRef.current = Date.now() + MANUAL_PAUSE_MS
      onManualScrollRef.current?.()
    }
    container.addEventListener('wheel', takeOver, { passive: true })
    container.addEventListener('touchstart', takeOver, { passive: true })
    container.addEventListener('touchmove', takeOver, { passive: true })
    return () => {
      container.removeEventListener('wheel', takeOver)
      container.removeEventListener('touchstart', takeOver)
      container.removeEventListener('touchmove', takeOver)
    }
  }, [])

  useWordPainter(
    containerRef,
    () => {
      const live = livePropsRef.current
      return computeActive(live.doc, live.offsetMs, getPositionRef.current())
    },
    playing,
    active.wordIndex,
    {
      onFrame: (state: ActiveWordState): void => {
        const container = containerRef.current
        if (!container || state.wordIndex < 0) return
        if (Date.now() < manualUntilRef.current) return
        const el = container.querySelector<HTMLElement>(`[data-wi="${state.wordIndex}"]`)
        if (!el) return
        const target = el.offsetTop - container.clientHeight * TARGET_RATIO
        container.scrollTop += (target - container.scrollTop) * LERP * scrollSpeedRef.current
      }
    }
  )

  return (
    <div
      ref={containerRef}
      data-testid="scroll-container"
      className="relative h-full w-full overflow-y-auto px-6"
    >
      <div
        className="mx-auto w-full max-w-3xl py-[30vh] leading-relaxed text-primary"
        style={{ fontSize }}
      >
        {flat.segWords.map((wordIndices, segIndex) => (
          <p key={segIndex} className="mb-6 last:mb-0" data-testid="scroll-segment">
            <KaraokeWordSpans
              words={flat.words}
              wordIndices={wordIndices}
              activeWordIndex={active.wordIndex}
              activeWordProgress={active.wordProgress}
              selectedWordIndex={selectedWordIndex}
              onWordClick={onWordClick}
            />
          </p>
        ))}
      </div>
    </div>
  )
}
