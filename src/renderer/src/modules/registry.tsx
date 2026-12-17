import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import type { ModuleManifest } from './manifest'
import { UnderConstructionPage } from './placeholders/page'

export interface ModuleEntry {
  manifest: ModuleManifest
  Page: LazyExoticComponent<ComponentType>
}

const placeholder = lazy(async () => ({ default: UnderConstructionPage }))

export const moduleRegistry: ModuleEntry[] = [
  {
    manifest: { id: 'dashboard', order: 0, route: '/', icon: 'house', titleKey: 'nav.dashboard' },
    Page: lazy(async () => import('./dashboard/page'))
  },
  {
    manifest: { id: 'teleprompter', order: 1, route: '/teleprompter', icon: 'presentation', titleKey: 'nav.teleprompter', descriptionKey: 'dashboard.cardTeleprompter' },
    Page: lazy(async () => import('./teleprompter/page'))
  },
  {
    manifest: { id: 'recognize', order: 2, route: '/recognize', icon: 'waveform', titleKey: 'nav.recognize', descriptionKey: 'dashboard.cardRecognize' },
    Page: lazy(async () => import('./recognize/page'))
  },
  {
    manifest: { id: 'records', order: 3, route: '/records', icon: 'clock-counter-clockwise', titleKey: 'nav.records' },
    Page: lazy(async () => import('./records/page'))
  },
  {
    manifest: { id: 'calendar', order: 4, route: '/calendar', icon: 'calendar-dots', titleKey: 'nav.calendar', descriptionKey: 'dashboard.cardCalendar' },
    Page: lazy(async () => import('./calendar/page'))
  },
  {
    manifest: { id: 'toolbox', order: 5, route: '/toolbox', icon: 'toolbox', titleKey: 'nav.toolbox', descriptionKey: 'dashboard.cardToolbox' },
    Page: placeholder
  },
  {
    manifest: { id: 'settings', order: 6, route: '/settings', icon: 'gear-six', titleKey: 'nav.settings' },
    Page: lazy(async () => import('./settings/page'))
  }
]

export function getNavModules(): { id: string; order: number }[] {
  return moduleRegistry
    .map((m) => ({ id: m.manifest.id, order: m.manifest.order }))
    .sort((a, b) => a.order - b.order)
}
