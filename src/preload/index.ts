import { contextBridge, ipcRenderer } from 'electron'
import type { AuroraApi } from '@shared/ipc'
import { IPC } from '@shared/ipc'

const api: AuroraApi = {
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    patch: (partial) => ipcRenderer.invoke(IPC.settingsPatch, partial)
  },
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo)
  }
}

contextBridge.exposeInMainWorld('aurora', api)
