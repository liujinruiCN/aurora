import { useEffect, useState } from 'react'

const QUERY = '(prefers-reduced-motion: reduce)'

/** 系统偏好「减少动态效果」的一次性查询（SSR / 无 matchMedia 环境按 false） */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia(QUERY).matches
  } catch {
    return false
  }
}

/**
 * 系统偏好「减少动态效果」的实时订阅（Plan 5 T7）：
 * matchMedia('(prefers-reduced-motion: reduce)') 的 change 事件同步 state，
 * 运行中改系统设置立即生效（星罐下落动画 / 识别页箭头浮动都会即时停/启）；卸载时移除监听。
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const query = window.matchMedia(QUERY)
    const onChange = (event: MediaQueryListEvent): void => setReduced(event.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  return reduced
}
