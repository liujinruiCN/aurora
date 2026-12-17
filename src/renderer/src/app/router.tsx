import { Suspense } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AppShell } from '../layout/app-shell'
import { moduleRegistry } from '../modules/registry'
import { UnderConstructionPage } from '../modules/placeholders/page'

export function AppRouter(): React.JSX.Element {
  return (
    <MemoryRouter>
      <Routes>
        <Route element={<AppShell />}>
          {moduleRegistry.map(({ manifest, Page }) => (
            <Route
              key={manifest.id}
              path={manifest.route}
              element={
                <Suspense fallback={<UnderConstructionPage />}>
                  <Page />
                </Suspense>
              }
            />
          ))}
        </Route>
      </Routes>
    </MemoryRouter>
  )
}
