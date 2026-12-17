import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { CSSProperties, MutableRefObject } from 'react'
import type { TranscriptDoc } from '@shared/transcript'
import type { DisplayMode } from '../../state/player'
import { computeActive, flattenDoc } from '../../lib/teleprompter/active'

export interface KaraokeTextProps {
  doc: TranscriptDoc
  /** 时间轴偏移（毫秒），由 computeActive 统一叠加。 */
  offsetMs: number
  /** 播放位置读取器（秒）；rAF 每帧调用，不经过 React 状态。 */
  getPosition: () => number
  fontSize: number
  /** 展示模式；line / scroll 由 Task 10 分流，当前统一按 karaoke 渲染。 */
  mode?: DisplayMode
  /** 仅在播放时启动 rAF；暂停时按 getPosition() 渲染一次。 */
  playing?: boolean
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

/**
 * rAF 路径只触碰 DOM：定位活动 span，写 `--p` 并把类名换成
 * karaoke-active / text-secondary（已完成）/ text-faint（未到），不经 React 重渲染。
 */
function paintActive(
  container: HTMLElement,
  lastWordRef: MutableRefObject<number>,
  wordIndex: number,
  wordProgress: number
): void {
  const spanAt = (wi: number): HTMLElement | null =>
    container.querySelector<HTMLElement>(`[data-wi="${wi}"]`)
  const prev = lastWordRef.current

  if (wordIndex === prev) {
    if (wordIndex >= 0) spanAt(wordIndex)?.style.setProperty('--p', String(wordProgress))
    return
  }

  const paint = (wi: number, kind: 'past' | 'future'): void => {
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

  if (wordIndex >= 0) {
    const span = spanAt(wordIndex)
    if (span) {
      span.classList.remove(CLASS_PAST, CLASS_FUTURE)
      span.classList.add(CLASS_ACTIVE)
      span.style.setProperty('--p', String(wordProgress))
    }
  }
  lastWordRef.current = wordIndex
}

export function KaraokeText({
  doc,
  offsetMs,
  getPosition,
  fontSize,
  mode = 'karaoke',
  playing = false
}: KaraokeTextProps): React.JSX.Element {
  void mode // line / scroll 的排版差异在 Task 10 接入，词级状态完全复用
  const containerRef = useRef<HTMLDivElement | null>(null)
  const lastWordRef = useRef(-1)
  const getPositionRef = useRef(getPosition)
  getPositionRef.current = getPosition
  const livePropsRef = useRef({ doc, offsetMs })
  livePropsRef.current = { doc, offsetMs }

  const flat = useMemo(() => flattenDoc(doc), [doc])

  // 渲染期按当前播放位置计算一次：初始渲染（含暂停态）即呈现正确状态；
  // 播放中的偶发重渲染也会被拉回真实位置，rAF 随后继续接管。
  const active = computeActive(doc, offsetMs, getPosition())
  const renderedWordRef = useRef(active.wordIndex)
  renderedWordRef.current = active.wordIndex
  useLayoutEffect(() => {
    lastWordRef.current = renderedWordRef.current
  })

  // rAF 循环仅在 playing 时运行；暂停态不跑循环（依赖渲染期计算），卸载/暂停即取消。
  useEffect(() => {
    if (!playing) return
    const container = containerRef.current
    if (!container) return
    let raf = 0
    const tick = (): void => {
      const live = livePropsRef.current
      const { wordIndex, wordProgress } = computeActive(
        live.doc,
        live.offsetMs,
        getPositionRef.current()
      )
      paintActive(container, lastWordRef, wordIndex, wordProgress)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  return (
    <div
      ref={containerRef}
      data-testid="karaoke-text"
      className="leading-relaxed text-primary"
      style={{ fontSize }}
    >
      {flat.segWords.map((wordIndices, segIndex) => (
        <p key={segIndex} className="mb-4 last:mb-0" data-testid="karaoke-segment">
          {wordIndices.map((wordIndex) => {
            const word = flat.words[wordIndex]!
            const text = word.text.trim()
            const isActive = wordIndex === active.wordIndex
            return (
              <Fragment key={wordIndex}>
                <span
                  data-testid="karaoke-word"
                  data-wi={wordIndex}
                  className={wordClass(wordIndex, active.wordIndex)}
                  style={isActive ? progressStyle(active.wordProgress) : undefined}
                >
                  {text}
                </span>
                {!CJK_TAIL_RE.test(text) && <span aria-hidden="true"> </span>}
              </Fragment>
            )
          })}
        </p>
      ))}
    </div>
  )
}
