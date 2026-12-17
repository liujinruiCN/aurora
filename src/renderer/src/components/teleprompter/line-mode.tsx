import { useEffect, useMemo, useRef, useState } from 'react'
import type { TranscriptDoc } from '@shared/transcript'
import { computeActive, flattenDoc } from '../../lib/teleprompter/active'
import { KaraokeWordSpans, useWordPainter } from './karaoke-text'

export interface LineModeProps {
  doc: TranscriptDoc
  offsetMs: number
  getPosition: () => number
  fontSize: number
  playing?: boolean
}

/** 前后段字号倍率。 */
const NEIGHBOR_FONT_SCALE = 0.6
/** 播放中重算当前段的间隔（毫秒）。 */
const RECOMPUTE_MS = 500

/**
 * 逐行模式（Plan 2 §5.3）：只渲染当前段及其前后各一段；当前段大字号居中，
 * 前后段 text-faint 小字。段内仍按词做卡拉 OK 填充（与 KaraokeText 同一绘制器）。
 * 播放中以 500ms 轻量间隔重渲染，推进窗口；暂停时按 getPosition() 渲染一次。
 */
export function LineMode({
  doc,
  offsetMs,
  getPosition,
  fontSize,
  playing = false
}: LineModeProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const getPositionRef = useRef(getPosition)
  getPositionRef.current = getPosition
  const livePropsRef = useRef({ doc, offsetMs })
  livePropsRef.current = { doc, offsetMs }
  const [, setTick] = useState(0)

  // 播放中每 500ms 触发一次重渲染，让窗口跟随当前段；暂停时不跑
  useEffect(() => {
    if (!playing) return
    const id = window.setInterval(() => setTick((tick) => tick + 1), RECOMPUTE_MS)
    return () => window.clearInterval(id)
  }, [playing])

  const flat = useMemo(() => flattenDoc(doc), [doc])
  const active = computeActive(doc, offsetMs, getPosition())
  const segCount = doc.segments.length
  const currentSeg = active.segIndex
  const first = Math.max(0, currentSeg - 1)
  const last = Math.min(segCount - 1, currentSeg + 1)
  const currentWords = flat.segWords[currentSeg] ?? []
  // 绘制器只改当前段内的词，邻段保持 text-faint 小字
  const paintRange =
    currentWords.length > 0
      ? { from: currentWords[0]!, to: currentWords[currentWords.length - 1]! }
      : undefined

  useWordPainter(
    containerRef,
    () => {
      const live = livePropsRef.current
      return computeActive(live.doc, live.offsetMs, getPositionRef.current())
    },
    playing,
    active.wordIndex,
    { paintRange }
  )

  const visible: number[] = []
  for (let segIndex = first; segIndex <= last; segIndex++) visible.push(segIndex)

  return (
    <div
      ref={containerRef}
      data-testid="line-mode"
      className="flex h-full w-full flex-col items-center justify-center gap-3 overflow-hidden px-6 py-5 text-center"
    >
      {visible.map((segIndex) => {
        const isCurrent = segIndex === currentSeg
        return (
          <p
            key={segIndex}
            data-testid="line-segment"
            data-current={isCurrent ? 'true' : undefined}
            className={isCurrent ? 'max-w-full text-primary' : 'line-clamp-2 max-w-full text-faint'}
            style={{
              fontSize: isCurrent ? fontSize : Math.max(1, Math.round(fontSize * NEIGHBOR_FONT_SCALE))
            }}
          >
            <KaraokeWordSpans
              words={flat.words}
              wordIndices={flat.segWords[segIndex] ?? []}
              activeWordIndex={isCurrent ? active.wordIndex : -1}
              activeWordProgress={active.wordProgress}
            />
          </p>
        )
      })}
    </div>
  )
}
