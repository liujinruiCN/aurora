import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { AuroraApi } from '@shared/ipc'
import { IPC } from '@shared/ipc'

const api: AuroraApi = {
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    patch: (partial) => ipcRenderer.invoke(IPC.settingsPatch, partial)
  },
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo),
    onOpenFile: (cb) => {
      const listener = (_event: IpcRendererEvent, path: string): void => cb(path)
      ipcRenderer.on(IPC.appOpenFile, listener)
      return () => {
        ipcRenderer.removeListener(IPC.appOpenFile, listener)
      }
    }
  },
  media: {
    probe: (path) => ipcRenderer.invoke(IPC.mediaProbe, path),
    peaks: (path, buckets) => ipcRenderer.invoke(IPC.mediaPeaks, path, buckets),
    decodePcm: (path, targetSampleRate) =>
      ipcRenderer.invoke(IPC.mediaDecodePcm, path, targetSampleRate)
  },
  dialog: {
    open: (kind) => ipcRenderer.invoke(IPC.dialogOpen, kind)
  }
}

contextBridge.exposeInMainWorld('aurora', api)
