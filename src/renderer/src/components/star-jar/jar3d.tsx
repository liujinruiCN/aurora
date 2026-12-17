import { lazy, Suspense, useMemo } from 'react'
import { cn } from '../../lib/cn'

/**
 * 3D 折纸星玻璃罐（Plan 4 T5）。
 * 选路：先做 WebGL 探测（探针 canvas 依次 try webgl2 → webgl），不可用 → 静态玻璃罐降级视图
 * （testid jar3d-fallback，玻璃渐变 + 真实点数文本）；可用 → lazy 加载 R3F 画布层。
 * lazy 让 three 相关代码从首屏路径剥离，只有真正出现 3D 罐的机器才加载。
 */

const Jar3DCanvas = lazy(() => import('./jar3d-canvas'))

export type Jar3DSize = 'lg' | 'sm'

export interface Jar3DProps {
  /** 累计积分（星数 = min(points, 200)） */
  points: number
  /** 路由/窗口可见时才渲染帧；false → frameloop 'never' 冻结 */
  active?: boolean
  size?: Jar3DSize
}

/**
 * WebGL 可用性探测：在一次性探针 canvas 上 try 创建 webgl2，再回退 webgl。
 * 任何异常（jsdom、禁用 GPU、上下文配额耗尽）都按不可用处理，走静态降级。
 */
export function detectWebGL(): boolean {
  if (typeof document === 'undefined') return false
  try {
    const probe = document.createElement('canvas')
    const context = probe.getContext('webgl2') ?? probe.getContext('webgl')
    return context !== null
  } catch {
    return false
  }
}

/** prefers-reduced-motion：命中则跳过下落/浮动动画，里程碑灯光关闭 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

const SIZE_CLASS: Record<Jar3DSize, string> = {
  lg: 'h-full w-full',
  sm: 'mx-auto h-36 w-28'
}

export function Jar3D({ points, active = true, size = 'lg' }: Jar3DProps): React.JSX.Element {
  // 每实例探测一次（探针 canvas 很便宜）；WebGL 可用性与系统动效偏好不随 props 变化
  const webgl = useMemo(detectWebGL, [])
  const reducedMotion = useMemo(prefersReducedMotion, [])

  if (!webgl) {
    return (
      <div
        data-testid="jar3d-fallback"
        data-points={points}
        className={cn(
          'relative flex items-center justify-center overflow-hidden rounded-b-[42%] rounded-t-[38%] border border-line-strong bg-gradient-to-b from-white/5 to-accent/10 backdrop-blur-sm',
          SIZE_CLASS[size]
        )}
      >
        <div aria-hidden className="absolute inset-x-2 bottom-2 h-16 rounded-b-[40%] bg-accent/15 blur-md" />
        <span
          data-testid="jar3d-count"
          className="relative text-3xl font-bold tabular-nums text-primary"
        >
          {points}
        </span>
      </div>
    )
  }

  return (
    <div data-testid="jar3d" data-points={points} className={cn('relative', SIZE_CLASS[size])}>
      <Suspense
        fallback={
          <div
            data-testid="jar3d-loading"
            className="h-full w-full animate-pulse rounded-[var(--radius-lg)] bg-accent/10"
          />
        }
      >
        <Jar3DCanvas points={points} active={active} reducedMotion={reducedMotion} />
      </Suspense>
    </div>
  )
}
