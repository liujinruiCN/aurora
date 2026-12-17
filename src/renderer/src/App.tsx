import { useEffect, useState } from 'react'
import { AppRouter } from './app/router'
import { AppToast } from './components/app-toast'
import { useAppStore } from './state/app'

export function App(): React.JSX.Element {
  const { hydrated, hydrate } = useAppStore()
  const [bootFallback, setBootFallback] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setBootFallback(true), 3000)
    hydrate()
      .then(() => clearTimeout(t))
      .catch((err) => console.error('hydrate failed', err))
    return () => clearTimeout(t)
  }, [hydrate])

  if (!hydrated && !bootFallback) {
    return <div className="h-full bg-app" />
  }
  return (
    <>
      <div className="aurora-backdrop" aria-hidden />
      <AppRouter />
      <AppToast />
    </>
  )
}
