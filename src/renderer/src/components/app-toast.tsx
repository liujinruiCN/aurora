import { useEffect } from 'react'
import { useToastStore } from '../state/toast'

const AUTO_HIDE_MS = 4000

/**
 * 全局提示条（Plan 4 T6）：固定在视口顶部居中，App 根部渲染，
 * 路由切换不销毁；4s 自动消失，点击可提前关闭。
 */
export function AppToast(): React.JSX.Element | null {
  const message = useToastStore((state) => state.message)
  const dismiss = useToastStore((state) => state.dismiss)

  useEffect(() => {
    if (message === null) return
    const timer = setTimeout(() => useToastStore.getState().dismiss(), AUTO_HIDE_MS)
    return () => clearTimeout(timer)
  }, [message])

  if (message === null) return null
  return (
    <div
      data-testid="app-toast"
      role="status"
      onClick={dismiss}
      className="fixed left-1/2 top-12 z-50 -translate-x-1/2 cursor-pointer rounded-[var(--radius-md)] border border-warning/40 bg-surface-2 px-4 py-2 text-xs text-warning shadow-lg"
    >
      {message}
    </div>
  )
}
