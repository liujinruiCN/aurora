import type { MediaInfo, PcmResult, PeaksResult } from './media'
import type { PracticeRecord, PracticeReportInput } from './practice'
import type { EngineStatus, JobEvent, RecognitionStartInput } from './recognition'
import type { AppSettings, DeepPartial } from './settings'
import type { RecordEntry } from './library'
import type { ModelStatus } from './models'
import type { TranscriptDoc } from './transcript'
import type { TtsSynthesizeInput, TtsSynthesizeResult } from './tts'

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
  practiceReport: 'practice:report',
  recognitionStart: 'recognition:start',
  recognitionCancel: 'recognition:cancel',
  recognitionEngines: 'recognition:engines',
  recognitionPickOutputDir: 'recognition:pickOutputDir',
  /** 结果面板输出定位：shell.showItemInFolder（T8） */
  recognitionRevealOutputs: 'recognition:revealOutputs',
  /** 主进程 → 渲染进程广播（BrowserWindow.getAllWindows()） */
  recognitionEvent: 'recognition:event',
  libraryUpdateTranscript: 'library:updateTranscript',
  ttsSynthesize: 'tts:synthesize',
  modelsList: 'models:list'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]

export interface AppInfo {
  name: string
  version: string
  platform: string
  isDev: boolean
}

export type DialogKind = 'media' | 'transcript' | 'any'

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
  recognition: {
    /** 入队一次识别任务（单并发 FIFO），返回任务 id */
    start(input: RecognitionStartInput): Promise<{ jobId: string }>
    /** 取消当前运行或排队中的任务（事件流会收到 error(canceled)） */
    cancel(jobId: string): Promise<void>
    /** 引擎可用性列表（含 OCR 语言包缺失等原因） */
    engines(): Promise<EngineStatus[]>
    /** 选择输出目录（目录对话框；取消返回 null） */
    pickOutputDir(): Promise<string | null>
    /** 在系统文件管理器中定位输出文件（主进程校验路径存在） */
    revealOutputs(path: string): Promise<void>
    /** 订阅识别事件广播，返回退订函数 */
    onEvent(cb: (event: JobEvent) => void): () => void
  }
  library: {
    /** 覆盖写转写正文并同步词数（结果面板段落编辑，Plan 3 T8） */
    updateTranscript(recordId: string, doc: TranscriptDoc): Promise<RecordEntry>
  }
  tts: {
    /** 文本合成 wav 并注册为材料（sherpa 优先、SAPI 保底） */
    synthesize(input: TtsSynthesizeInput): Promise<TtsSynthesizeResult>
  }
  file: {
    /**
     * 拖放文件在磁盘上的路径（webUtils.getPathForFile）。
     * 合成 File（非磁盘来源）返回空串；非 File 对象可能抛错。
     * 入参为 unknown：node tsconfig 无 DOM lib，渲染进程侧传 File。
     */
    getPathForFile(file: unknown): string
  }
  models: {
    /** 模型资产状态列表（present 用于识别页引擎可用性提示；下载/导入为设置页能力） */
    list(): Promise<ModelStatus[]>
  }
}
