import { useEffect, useState } from 'react'
import { AppRouter } from './app/router'
import { AppToast } from './components/app-toast'
import { Onboarding, selectOnboardingVisible } from './components/onboarding/onboarding'
import { useAppStore } from './state/app'

export function App(): React.JSX.Element {
  const { hydrated, hydrate } = useAppStore()
  /** 首启新手向导（Plan 6 T9）：hydrate 后 onboardingDone !== true → 显示；订阅 store 响应外部 patch */
  const onboardingVisible = useAppStore(selectOnboardingVisible)
  const [bootFallback, setBootFallback] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setBootFallback(true), 3000)
    hydrate()
      .then(() => clearTimeout(t))
      .catch((err) => console.error('hydrate failed', err))
    return () => clearTimeout(t)
  }, [hydrate])

  // 主进程 settings:changed 广播 → store 同步（e2e 直接 patch onboardingDone 时遮罩自动隐藏）
  useEffect(
    () =>
      window.aurora.settings.onChange((next) => {
        useAppStore.getState().applySettings(next)
      }),
    []
  )

  if (!hydrated && !bootFallback) {
    return <div className="h-full bg-app" />
  }
  return (
    <>
      <div className="aurora-backdrop" aria-hidden />
      <AppRouter />
      <AppToast />
      {onboardingVisible && <Onboarding />}
    </>
  )
}
