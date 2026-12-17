import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { CSSProperties, MutableRefObject, RefObject } from 'react'
import type { TranscriptDoc, TranscriptWord } from '@shared/transcript'
import type { DisplayMode } from '../../state/player'
import type { ActiveWordState } from '../../lib/teleprompter/active'
import { computeActive, flattenDoc } from '../../lib/teleprompter/active'

export interface KaraokeTextProps {
  doc: TranscriptDoc
  /** 时间轴偏移（毫秒），由 computeActive 统一叠加。 */
  offsetMs: number
  /** 播放位置读取器（秒）；rAF 每帧调用，不经过 React 状态。 */
  getPosition: () => number
  fontSize: number
  /** 展示模式；line / scroll 由 Task 10 分流到各自组件，KaraokeText 只承载 karaoke。 */
  mode?: DisplayMode
  /** 仅在播放时启动 rAF；暂停时按 getPosition() 渲染一次。 */
  playing?: boolean
  /** 词编辑选中项（全局词索引）；仅暂停时由 Stage 写入。 */
  selectedWordIndex?: number | null
  /** 词点击回调（暂停时命中，播放中由 Stage 忽略）。 */
  onWordClick?: (wordIndex: number) => void
}

const CLASS_PAST = 'text-secondary'
const CLASS_ACTIVE = 'karaoke-active'
const CLASS_FUTURE = 'text-faint'

/**
 * 词尾为 CJK（含假名/中日韩标点/全角符号）时不追加空格，避免中文、日文词间出现空隙；
 * 其余西文词以单个普通空格 span 分隔。词尾检测即可覆盖「词内无空格」的常见转写输出。
 */
const CJK_TAIL_RE = /[\u3000-\u303f\u3040-\u30ff\u4e00-\u9fff\uff00-\uffef]$/

/** 进度写入活动 span 的 CSS 变量 `--p`（自定义属性需绕过 CSSProperties 类型）。 */
function progressStyle(progress: number): CSSProperties {
  return { '--p': String(progress) } as unknown as CSSProperties
}

function wordClass(wordIndex: number, activeIndex: number): string {
  if (wordIndex < activeIndex) return CLASS_PAST
  if (wordIndex === activeIndex) return CLASS_ACTIVE
  return CLASS_FUTURE
}

/** 需要改写的全局词索引区间（含端点）；缺省不限。 */
export interface PaintRange {
  from: number
  to: number
}

/**
 * rAF 路径只触碰 DOM：定位活动 span，写 `--p` 并把类名换成
 * karaoke-active / text-secondary（已完成）/ text-faint（未到），不经 React 重渲染。
 * `range` 存在时只改区间内的 span（LineMode 用来避免给邻段涂色）。
 */
function paintActive(
  container: HTMLElement,
  lastWordRef: MutableRefObject<number>,
  wordIndex: number,
  wordProgress: number,
  range?: PaintRange
): void {
  const spanAt = (wi: number): HTMLElement | null =>
    container.querySelector<HTMLElement>(`[data-wi="${wi}"]`)
  const inRange = (wi: number): boolean => !range || (wi >= range.from && wi <= range.to)
  const prev = lastWordRef.current

  if (wordIndex === prev) {
    if (wordIndex >= 0 && inRange(wordIndex)) {
      spanAt(wordIndex)?.style.setProperty('--p', String(wordProgress))
    }
    return
  }

  const paint = (wi: number, kind: 'past' | 'future'): void => {
    if (!inRange(wi)) return
    const span = spanAt(wi)
    if (!span) return
    span.classList.toggle(CLASS_PAST, kind === 'past')
    span.classList.toggle(CLASS_FUTURE, kind === 'future')
    span.classList.remove(CLASS_ACTIVE)
  }

  if (prev >= 0) {
    if (wordIndex > prev) {
      // 正常前进或前跳：旧活动词与跨越的词都变为完成态
      for (let wi = prev; wi < wordIndex; wi++) paint(wi, 'past')
    } else {
      // 回跳：跨越的词退回未到态，旧活动词也退回未到态
      for (let wi = wordIndex + 1; wi <= prev; wi++) paint(wi, 'future')
    }
  }

  if (wordIndex >= 0 && inRange(wordIndex)) {
    const span = spanAt(wordIndex)
    if (span) {
      span.classList.remove(CLASS_PAST, CLASS_FUTURE)
      span.classList.add(CLASS_ACTIVE)
      span.style.setProperty('--p', String(wordProgress))
    }
  }
  lastWordRef.current = wordIndex
}

export interface WordPainterOptions {
  /** 仅在这些全局词索引（含端点）内改类；LineMode 用于把绘制限制在当前段。 */
  paintRange?: PaintRange
  /** 每帧附加回调（ScrollMode 用来跟随滚动），在涂色之后调用。 */
  onFrame?: (active: ActiveWordState) => void
}

/**
 * 三种展示模式共享的词级绘制器：仅在 playing 时跑 rAF，每帧只做 DOM 操作。
 * `anchorWordIndex` 为渲染期按当前播放位置算出的活动词，每次渲染同步进绘制状态，
 * 保证 React 重渲染与 rAF 增量涂色不互相踩踏。暂停时不跑循环（渲染期状态即真相）。
 */
export function useWordPainter(
  containerRef: RefObject<HTMLElement | null>,
  getActive: () => ActiveWordState,
  playing: boolean,
  anchorWordIndex: number,
  options?: WordPainterOptions
): void {
  const lastWordRef = useRef(anchorWordIndex)
  useLayoutEffect(() => {
    lastWordRef.current = anchorWordIndex
  })
  const getActiveRef = useRef(getActive)
  getActiveRef.current = getActive
  const optionsRef = useRef(options)
  optionsRef.current = options

  useEffect(() => {
    if (!playing) return
    const container = containerRef.current
    if (!container) return
    let raf = 0
    const tick = (): void => {
      const active = getActiveRef.current()
      const current = optionsRef.current
      paintActive(container, lastWordRef, active.wordIndex, active.wordProgress, current?.paintRange)
      current?.onFrame?.(active)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, containerRef])
}

export interface KaraokeWordSpansProps {
  /** `flattenDoc(doc).words`（全局词序）。 */
  words: TranscriptWord[]
  /** 该段的全局词索引（按时间序）。 */
  wordIndices: number[]
  /** 渲染期活动词；-1 表示该段没有活动词。 */
  activeWordIndex: number
  activeWordProgress: number
  /** 词编辑选中项（全局词索引）；选中词加高亮环（T11）。 */
  selectedWordIndex?: number | null
  /** 词点击回调；只有 karaoke / scroll 传入，line 模式不参与编辑。 */
  onWordClick?: (wordIndex: number) => void
}

/** 选中词的视觉环（点击是否生效由 Stage 依播放态决定，这里只负责外观与回调）。 */
const CLASS_SELECTED = 'rounded-sm outline outline-2 outline-accent'

/**
 * 单段词 span 的共享渲染：`data-testid="karaoke-word"` + `data-wi` 为全局词索引。
 * 三种模式共用同一 DOM 契约，rAF 绘制器与词点击（T11）都依赖它。
 */
export function KaraokeWordSpans({
  words,
  wordIndices,
  activeWordIndex,
  activeWordProgress,
  selectedWordIndex = null,
  onWordClick
}: KaraokeWordSpansProps): React.JSX.Element {
  return (
    <>
      {wordIndices.map((wordIndex) => {
        const word = words[wordIndex]!
        const text = word.text.trim()
        const selected = wordIndex === selectedWordIndex
        return (
          <Fragment key={wordIndex}>
            <span
              data-testid="karaoke-word"
              data-wi={wordIndex}
              data-selected={selected ? 'true' : undefined}
              className={`${wordClass(wordIndex, activeWordIndex)}${onWordClick ? ' cursor-pointer' : ''}${selected ? ` ${CLASS_SELECTED}` : ''}`}
              style={
                wordIndex === activeWordIndex ? progressStyle(activeWordProgress) : undefined
              }
              onClick={onWordClick ? () => onWordClick(wordIndex) : undefined}
            >
              {text}
            </span>
            {!CJK_TAIL_RE.test(text) && <span aria-hidden="true"> </span>}
          </Fragment>
        )
      })}
    </>
  )
}

export function KaraokeText({
  doc,
  offsetMs,
  getPosition,
  fontSize,
  mode = 'karaoke',
  playing = false,
  selectedWordIndex = null,
  onWordClick
}: KaraokeTextProps): React.JSX.Element {
  void mode // line / scroll 已分流到独立组件，词级状态完全复用
  const containerRef = useRef<HTMLDivElement | null>(null)
  const getPositionRef = useRef(getPosition)
  getPositionRef.current = getPosition
  const livePropsRef = useRef({ doc, offsetMs })
  livePropsRef.current = { doc, offsetMs }

  const flat = useMemo(() => flattenDoc(doc), [doc])

  // 渲染期按当前播放位置计算一次：初始渲染（含暂停态）即呈现正确状态；
  // 播放中的偶发重渲染也会被拉回真实位置，rAF 随后继续接管。
  const active = computeActive(doc, offsetMs, getPosition())

  useWordPainter(
    containerRef,
    () => {
      const live = livePropsRef.current
      return computeActive(live.doc, live.offsetMs, getPositionRef.current())
    },
    playing,
    active.wordIndex
  )

  return (
    <div
      ref={containerRef}
      data-testid="karaoke-text"
      className="leading-relaxed text-primary"
      style={{ fontSize }}
    >
      {flat.segWords.map((wordIndices, segIndex) => (
        <p key={segIndex} className="mb-4 last:mb-0" data-testid="karaoke-segment">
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
  )
}
