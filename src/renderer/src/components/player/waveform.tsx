import { useEffect, useRef } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { cn } from '../../lib/cn'

export interface WaveformProps {
  /** 归一化峰值（0..1，顺序即时间顺序）。 */
  peaks: number[]
  duration: number
  getPosition: () => number
  onSeek: (sec: number) => void
  className?: string
}

const FALLBACK_ACCENT = '#8b5cf6'
const FALLBACK_UNPLAYED = 'rgba(255, 255, 255, 0.16)'

function readToken(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value.length > 0 ? value : fallback
}

export function Waveform({
  peaks,
  duration,
  getPosition,
  onSeek,
  className
}: WaveformProps): React.JSX.Element {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const draggingRef = useRef(false)
  const peaksRef = useRef(peaks)
  peaksRef.current = peaks
  const durationRef = useRef(duration)
  durationRef.current = duration
  const getPositionRef = useRef(getPosition)
  getPositionRef.current = getPosition
  const onSeekRef = useRef(onSeek)
  onSeekRef.current = onSeek
  const drawRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas) return
    // jsdom 的 canvas 无 2d 实现（getContext 返回 null）→ 安全降级为不绘制。
    const ctx = canvas.getContext('2d')

    let width = 0
    let height = 0
    let raf = 0
    let lastProgress = Number.NaN
    let tokenTheme: string | null = null
    let accent = FALLBACK_ACCENT
    let unplayed = FALLBACK_UNPLAYED

    const refreshTokens = (): boolean => {
      const theme = document.documentElement.dataset.theme ?? ''
      if (theme === tokenTheme) return false
      tokenTheme = theme
      accent = readToken('--accent', FALLBACK_ACCENT)
      unplayed = readToken('--border-strong', FALLBACK_UNPLAYED)
      return true
    }

    const draw = (): void => {
      if (!ctx || width === 0 || height === 0) return
      refreshTokens()
      ctx.clearRect(0, 0, width, height)
      const data = peaksRef.current
      if (data.length === 0) return
      const total = Math.max(durationRef.current, 0.001)
      const progress = Math.min(Math.max(getPositionRef.current() / total, 0), 1)
      const gap = 2
      const step = width / data.length
      const barWidth = Math.max(step - gap, 1)
      const mid = height / 2
      for (let i = 0; i < data.length; i++) {
        const peak = Math.min(Math.max(data[i] ?? 0, 0), 1)
        const barHeight = Math.max(peak * (height - 4), 2)
        const x = i * step + (step - barWidth) / 2
        const played = progress > i / data.length
        ctx.fillStyle = played ? accent : unplayed
        ctx.globalAlpha = played ? 1 : 0.5
        ctx.fillRect(x, mid - barHeight / 2, barWidth, barHeight)
      }
      ctx.globalAlpha = 1
    }
    drawRef.current = draw

    const resize = (): void => {
      const rect = wrap.getBoundingClientRect()
      width = rect.width || wrap.clientWidth
      height = rect.height || wrap.clientHeight
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.max(Math.round(width * dpr), 1)
      canvas.height = Math.max(Math.round(height * dpr), 1)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      lastProgress = Number.NaN
      draw()
    }

    const tick = (): void => {
      const themeChanged = refreshTokens()
      const total = Math.max(durationRef.current, 0.001)
      const progress = Math.min(Math.max(getPositionRef.current() / total, 0), 1)
      if (themeChanged || Number.isNaN(lastProgress) || Math.abs(progress - lastProgress) > 0.0005) {
        lastProgress = progress
        draw()
      }
      raf = requestAnimationFrame(tick)
    }

    resize()
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => resize())
      observer.observe(wrap)
    } else {
      window.addEventListener('resize', resize)
    }
    raf = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(raf)
      observer?.disconnect()
      window.removeEventListener('resize', resize)
      drawRef.current = null
    }
  }, [])

  // 峰值或时长变化（换曲 / 重新分析）时立即重绘，不等下一帧节流窗口。
  useEffect(() => {
    drawRef.current?.()
  }, [peaks, duration])

  const seekFromClientX = (clientX: number): void => {
    const wrap = wrapRef.current
    const total = durationRef.current
    if (!wrap || !(total > 0)) return
    const rect = wrap.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1)
    onSeekRef.current(ratio * total)
  }

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    draggingRef.current = true
    e.currentTarget.setPointerCapture?.(e.pointerId)
    seekFromClientX(e.clientX)
  }

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (draggingRef.current) seekFromClientX(e.clientX)
  }

  const handlePointerEnd = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!draggingRef.current) return
    draggingRef.current = false
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  return (
    <div
      ref={wrapRef}
      data-testid="waveform"
      className={cn('relative h-20 w-full cursor-pointer touch-none select-none', className)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
    >
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden />
    </div>
  )
}
