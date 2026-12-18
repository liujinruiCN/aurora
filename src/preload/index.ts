import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AuroraApi } from '@shared/ipc'
import { IPC } from '@shared/ipc'
import type { ModelProgressEvent } from '@shared/models'
import type { JobEvent } from '@shared/recognition'
import type { ToolboxProgressEvent } from '@shared/toolbox'

// P11：app:openFile 是一次性广播，可能在页面订阅前到达（preload 先于 React 挂载，
// 路由又是 lazy 加载）。无订阅者时先暂存，首个订阅者在注册后立即收到并清空。
let pendingOpenFile: string | null = null
const openFileSubs = new Set<(path: string) => void>()

ipcRenderer.on(IPC.appOpenFile, (_event, path: string) => {
  if (openFileSubs.size === 0) {
    pendingOpenFile = path
  } else {
    openFileSubs.forEach((fn) => fn(path))
  }
})

const api: AuroraApi = {
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    patch: (partial) => ipcRenderer.invoke(IPC.settingsPatch, partial),
    onChange: (cb) => {
      const listener = (_event: unknown, next: Parameters<typeof cb>[0]): void => cb(next)
      ipcRenderer.on(IPC.settingsChanged, listener)
      return () => {
        ipcRenderer.removeListener(IPC.settingsChanged, listener)
      }
    },
    migrate: (kind) => ipcRenderer.invoke(IPC.settingsMigrate, { kind })
  },
  cache: {
    stat: () => ipcRenderer.invoke(IPC.cacheStat),
    clear: () => ipcRenderer.invoke(IPC.cacheClear)
  },
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo),
    paths: () => ipcRenderer.invoke(IPC.appPaths),
    openDir: (path) => ipcRenderer.invoke(IPC.appOpenDir, path),
    relaunch: () => ipcRenderer.invoke(IPC.appRelaunch),
    onOpenFile: (cb) => {
      openFileSubs.add(cb)
      if (pendingOpenFile !== null) {
        const path = pendingOpenFile
        pendingOpenFile = null
        cb(path)
      }
      return () => {
        openFileSubs.delete(cb)
      }
    }
  },
  media: {
    probe: (path) => ipcRenderer.invoke(IPC.mediaProbe, path),
    peaks: (path, buckets) => ipcRenderer.invoke(IPC.mediaPeaks, path, buckets),
    decodePcm: (path, targetSampleRate) =>
      ipcRenderer.invoke(IPC.mediaDecodePcm, path, targetSampleRate)
  },
  transcript: {
    read: (path) => ipcRenderer.invoke(IPC.transcriptRead, path)
  },
  dialog: {
    open: (kind) => ipcRenderer.invoke(IPC.dialogOpen, kind),
    save: (payload) => ipcRenderer.invoke(IPC.dialogSave, payload)
  },
  practice: {
    report: (input) => ipcRenderer.invoke(IPC.practiceReport, input)
  },
  recognition: {
    start: (input) => ipcRenderer.invoke(IPC.recognitionStart, input),
    cancel: (jobId) => ipcRenderer.invoke(IPC.recognitionCancel, jobId),
    engines: () => ipcRenderer.invoke(IPC.recognitionEngines),
    revealOutputs: (path) => ipcRenderer.invoke(IPC.recognitionRevealOutputs, path),
    onEvent: (cb) => {
      // 事件为广播（非一次性），退订时须移除同一 listener 引用
      const listener = (_event: unknown, event: JobEvent): void => cb(event)
      ipcRenderer.on(IPC.recognitionEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.recognitionEvent, listener)
      }
    }
  },
  library: {
    updateTranscript: (recordId, doc) =>
      ipcRenderer.invoke(IPC.libraryUpdateTranscript, recordId, doc),
    list: () => ipcRenderer.invoke(IPC.libraryList),
    getTranscript: (recordId) => ipcRenderer.invoke(IPC.libraryGetTranscript, { recordId }),
    setCategory: (materialId, category) =>
      ipcRenderer.invoke(IPC.librarySetCategory, { materialId, category }),
    removeRecord: (recordId, deleteFiles) =>
      ipcRenderer.invoke(IPC.libraryRemoveRecord, { recordId, deleteFiles }),
    sourceStatus: (paths) => ipcRenderer.invoke(IPC.librarySourceStatus, { paths }),
    revealSource: (path) => ipcRenderer.invoke(IPC.libraryRevealSource, { path })
  },
  tts: {
    synthesize: (input) => ipcRenderer.invoke(IPC.ttsSynthesize, input)
  },
  file: {
    // F1：Electron 32 起 File.path 被移除，改用 webUtils.getPathForFile（官方拖放模式）。
    // File 跨 contextBridge 以代理 DOM 对象传递；node tsconfig 无 DOM lib，故以 unknown 接收后透传。
    getPathForFile: (file: unknown) =>
      webUtils.getPathForFile(file as Parameters<typeof webUtils.getPathForFile>[0])
  },
  models: {
    list: () => ipcRenderer.invoke(IPC.modelsList),
    download: (id) => ipcRenderer.invoke(IPC.modelsDownload, { id }),
    import: (id) => ipcRenderer.invoke(IPC.modelsImport, { id }),
    remove: (id) => ipcRenderer.invoke(IPC.modelsRemove, { id }),
    onProgress: (cb) => {
      // 广播事件（非一次性），退订时须移除同一 listener 引用
      const listener = (_event: unknown, event: ModelProgressEvent): void => cb(event)
      ipcRenderer.on(IPC.modelsProgress, listener)
      return () => {
        ipcRenderer.removeListener(IPC.modelsProgress, listener)
      }
    }
  },
  activity: {
    summary: () => ipcRenderer.invoke(IPC.activitySummary)
  },
  week: {
    get: () => ipcRenderer.invoke(IPC.weekGet),
    redraw: () => ipcRenderer.invoke(IPC.weekRedraw)
  },
  toolbox: {
    run: (input) => ipcRenderer.invoke(IPC.toolboxRun, input),
    onProgress: (cb) => {
      // 广播事件（非一次性），退订时须移除同一 listener 引用
      const listener = (_event: unknown, event: ToolboxProgressEvent): void => cb(event)
      ipcRenderer.on(IPC.toolboxProgress, listener)
      return () => {
        ipcRenderer.removeListener(IPC.toolboxProgress, listener)
      }
    },
    reveal: (path) => ipcRenderer.invoke(IPC.toolboxReveal, path)
  },
  windowApi: {
    // Plan 6 T2：fire-and-forget（调用方不等待主进程结果）；
    // 失败仅影响原生按钮配色，吞掉 rejection 避免未处理拒绝告警。
    setTheme: (mode) => {
      void ipcRenderer.invoke(IPC.windowTheme, { mode }).catch(() => undefined)
    }
  }
}

contextBridge.exposeInMainWorld('aurora', api)
