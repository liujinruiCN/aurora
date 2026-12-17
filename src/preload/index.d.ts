import type { AuroraApi } from '../shared/ipc'

declare global {
  interface Window {
    aurora: AuroraApi
  }
}

export {}
