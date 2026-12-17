import { useEffect, useState } from 'react'

/**
 * 页面可见性订阅（Plan 5 T7）：`document.visibilityState !== 'hidden'`。
 * 仪表盘星罐与日历大星罐共用：窗口最小化/切走时把 `active` 传 false，
 * Jar3D 画布 frameloop 冻结为 'never'，不再空转帧循环；回到前台自动恢复。
 * 卸载时移除监听；SSR/纯 node 环境按可见处理（React 渲染前用初始值）。
 */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
  )

  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const onChange = (): void => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])

  return visible
}
