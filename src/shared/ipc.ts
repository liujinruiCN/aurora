import type { MediaInfo, PcmResult, PeaksResult } from './media'
import type { AppSettings, DeepPartial } from './settings'

export const IPC = {
  settingsGet: 'settings:get',
  settingsPatch: 'settings:patch',
  appInfo: 'app:info',
  appOpenFile: 'app:openFile',
  mediaProbe: 'media:probe',
  mediaPeaks: 'media:peaks',
  mediaDecodePcm: 'media:decodePcm',
  transcriptRead: 'transcript:read',
  dialogOpen: 'dialog:open',
  practiceReport: 'practice:report'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]

export interface AppInfo {
  name: string
  version: string
  platform: string
  isDev: boolean
}

export type DialogKind = 'media' | 'transcript'

export interface AppDialogApi {
  /** 打开系统文件选择框，返回所选路径（取消时为空数组） */
  open(kind: DialogKind): Promise<string[]>
}

export interface AuroraApi {
  settings: {
    get(): Promise<AppSettings>
    patch(partial: DeepPartial<AppSettings>): Promise<AppSettings>
  }
  app: {
    info(): Promise<AppInfo>
    /** 订阅「打开媒体文件」广播（含 AURORA_OPEN_FILE 启动参数），返回退订函数 */
    onOpenFile(cb: (path: string) => void): () => void
  }
  media: {
    probe(path: string): Promise<MediaInfo>
    peaks(path: string, buckets?: number): Promise<PeaksResult>
    decodePcm(path: string, targetSampleRate: number): Promise<PcmResult>
  }
  transcript: {
    /** 读取转写文件全文（主进程校验路径后以 utf8 读取） */
    read(path: string): Promise<string>
  }
  dialog: AppDialogApi
}
