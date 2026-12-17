import type { MediaInfo, PcmResult, PeaksResult } from './media'
import type { PracticeRecord, PracticeReportInput } from './practice'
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
  dialogSave: 'dialog:save',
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

export interface SaveDialogPayload {
  /** 建议文件名（含扩展名，作为对话框 defaultPath） */
  defaultName: string
  /** 要写入的文本内容（utf8） */
  content: string
}

export interface AppDialogApi {
  /** 打开系统文件选择框，返回所选路径（取消时为空数组） */
  open(kind: DialogKind): Promise<string[]>
  /** 打开保存对话框并由主进程写文件；取消返回 null，成功返回保存路径 */
  save(payload: SaveDialogPayload): Promise<string | null>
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
  practice: {
    /** 上报一次练习（主进程持久化到 practice.json 并返回落库记录） */
    report(input: PracticeReportInput): Promise<PracticeRecord>
  }
  file: {
    /**
     * 拖放文件在磁盘上的路径（webUtils.getPathForFile）。
     * 合成 File（非磁盘来源）返回空串；非 File 对象可能抛错。
     * 入参为 unknown：node tsconfig 无 DOM lib，渲染进程侧传 File。
     */
    getPathForFile(file: unknown): string
  }
}
