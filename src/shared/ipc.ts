import type { ActivitySummary } from './activity'
import type { MediaInfo, PcmResult, PeaksResult } from './media'
import type { PracticeRecord, PracticeReportInput } from './practice'
import type { EnginesPayload, JobEvent, RecognitionStartInput } from './recognition'
import type { AppSettings, DeepPartial } from './settings'
import type { MaterialCategory, LibrarySnapshot, MaterialEntry, RecordEntry } from './library'
import type { ModelId, ModelProgressEvent, ModelStatus } from './models'
import type { TranscriptDoc } from './transcript'
import type { TtsSynthesizeInput, TtsSynthesizeResult } from './tts'
import type { WeekSet } from './weekset'
import type {
  ToolboxProgressEvent,
  ToolboxRunInput,
  ToolboxRunResult
} from './toolbox'

export const IPC = {
  settingsGet: 'settings:get',
  settingsPatch: 'settings:patch',
  /**
   * settings 变更广播（主进程 → 所有窗口，Plan 6 T9）：e2e 直接 patch
   * onboardingDone 后渲染层 store 经此通道感知并隐藏向导遮罩。
   */
  settingsChanged: 'settings:changed',
  /**
   * 存储目录迁移（Plan 6 T6）：dialog 选目标 → 递归复制 → 写 settings → needRestart；
   * kind='userData'（Plan 7 R）：整树复制当前 userData → 写注册表位置记录 → needRestart，
   * 重启后自动清理旧位置（默认目录最终不留任何文件）。
   */
  settingsMigrate: 'settings:migrate',
  /** 缓存统计/清理（Plan 6 T7 / Ruling U3）：范围仅 cache 下 tts/recognition 两子目录 */
  cacheStat: 'cache:stat',
  cacheClear: 'cache:clear',
  appInfo: 'app:info',
  appOpenFile: 'app:openFile',
  /**
   * 自动重启（Rider v0.1.3）：userData 迁移成功后渲染层立即调用
   * `app.relaunch(); app.exit(0)`——消除「复制完成 → 新位置生效」之间的漂移丢失窗口。
   * 调用失败时渲染层回退手动重启提示（既有文案）。
   */
  appRelaunch: 'app:relaunch',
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
  /** 结果面板输出定位：shell.showItemInFolder（T8） */
  recognitionRevealOutputs: 'recognition:revealOutputs',
  /** 主进程 → 渲染进程广播（BrowserWindow.getAllWindows()） */
  recognitionEvent: 'recognition:event',
  libraryUpdateTranscript: 'library:updateTranscript',
  /** 记录页（T9）：材料+记录快照 / 正文回读 / 分类 / 删除 / 断链探测 / 定位源文件 */
  libraryList: 'library:list',
  libraryGetTranscript: 'library:getTranscript',
  librarySetCategory: 'library:setCategory',
  libraryRemoveRecord: 'library:removeRecord',
  librarySourceStatus: 'library:sourceStatus',
  libraryRevealSource: 'library:revealSource',
  ttsSynthesize: 'tts:synthesize',
  modelsList: 'models:list',
  /** 模型管理（Plan 4 T7）：下载启动（进度走 models:progress 广播）/ 本地导入 / 删除 */
  modelsDownload: 'models:download',
  modelsImport: 'models:import',
  modelsRemove: 'models:remove',
  /** 主进程 → 渲染进程广播（BrowserWindow.getAllWindows()） */
  modelsProgress: 'models:progress',
  /** 存储设置（Plan 4 T7）：三目录路径 / 在系统文件管理器中打开（白名单目录） */
  appPaths: 'app:paths',
  appOpenDir: 'app:openDir',
  /** 学习活动聚合视图（Plan 4 T1）：仪表盘/日历/星罐共用，服务内 2s 缓存 */
  activitySummary: 'activity:summary',
  /** 每周抽题（Plan 4 T2）：同周幂等读取 / 覆盖重抽 */
  weekGet: 'week:get',
  weekRedraw: 'week:redraw',
  /** 媒体工具箱（Plan 5 T1）：任务启动立即返回 taskId，进度/结果走 toolbox:progress 广播 */
  toolboxRun: 'toolbox:run',
  /** 主进程 → 渲染进程广播（BrowserWindow.getAllWindows()） */
  toolboxProgress: 'toolbox:progress',
  /** 输出文件定位：shell.showItemInFolder（校验路径存在） */
  toolboxReveal: 'toolbox:reveal',
  /** 原生标题栏按钮主题适配（Plan 6 T2，issue #1）：渲染层主题切换 → 所有窗口覆盖层配色 */
  windowTheme: 'window:theme'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]

export interface AppInfo {
  name: string
  version: string
  platform: string
  isDev: boolean
}

export type DialogKind = 'media' | 'transcript' | 'any'

/** 存储设置展示的目录（app:paths） */
export interface AppPaths {
  modelsDir: string
  exportsDir: string
  userDataDir: string
}

/**
 * 可迁移的存储目录种类（设置页「迁移」按钮）：
 * - models/exports：单目录迁移，复制成功后 patch settings；
 * - userData：整个用户数据目录迁移（Plan 7 R），整树复制成功后写注册表位置记录
 *   （HKCU\Software\Aurora），重启生效并在下次启动清理旧位置。
 */
export type StorageKind = 'models' | 'exports' | 'userData'

/**
 * settings:migrate 结果：
 * - 用户在目录对话框中取消 → `{canceled:true}`（不复制、不写 settings）；
 * - 复制完成且 settings 已写入 → `{needRestart:true,target}`（运行时服务仍指向旧目录）。
 */
export type MigrateResult =
  | { canceled: true }
  | { canceled: false; needRestart: true; target: string; copiedFiles: number }

/** cache:stat —— 缓存两子目录体积快照（totalBytes = ttsBytes + recognitionBytes） */
export interface CacheStat {
  ttsBytes: number
  recognitionBytes: number
  totalBytes: number
}

/** cache:clear —— 清除后释放的字节数（以清除前统计为准） */
export interface CacheClearResult {
  freedBytes: number
}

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
    /**
     * 订阅 settings 变更广播（Plan 6 T9）：任一窗口 patch 成功后主进程广播完整
     * settings，渲染层 store 借此同步（含 e2e 直接 patch onboardingDone 的场景）。
     * 返回退订函数。
     */
    onChange(cb: (settings: AppSettings) => void): () => void
    /**
     * 迁移模型/导出目录（Plan 6 T6）：原生目录框选目标（必须不存在或为空，
     * 同路径/非空目标拒绝）→ 递归复制 → 写 settings → 提示重启生效。
     */
    migrate(kind: StorageKind): Promise<MigrateResult>
  }
  cache: {
    /** 缓存体积快照（仅 TTS 与识别临时缓存两个子目录） */
    stat(): Promise<CacheStat>
    /** 清除 TTS 与识别临时缓存（删除并重建空目录），返回释放字节数 */
    clear(): Promise<CacheClearResult>
  }
  app: {
    info(): Promise<AppInfo>
    /** 存储设置：模型/导出/用户数据目录（主进程实际路径） */
    paths(): Promise<AppPaths>
    /** 在系统文件管理器中打开已知目录（主进程白名单校验并确保目录存在） */
    openDir(path: string): Promise<void>
    /**
     * 自动重启（Rider v0.1.3）：主进程 `app.relaunch(); app.exit(0)`。
     * userData 迁移成功后立即调用，避免新旧位置双写漂移；invoke 失败时回退手动重启提示。
     */
    relaunch(): Promise<void>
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
    /** 引擎可用性 + 说话人分离可用性（Plan 6 T4：diarization 默认开的前提） */
    engines(): Promise<EnginesPayload>
    /** 在系统文件管理器中定位输出文件（主进程校验路径存在） */
    revealOutputs(path: string): Promise<void>
    /** 订阅识别事件广播，返回退订函数 */
    onEvent(cb: (event: JobEvent) => void): () => void
  }
  library: {
    /** 覆盖写转写正文并同步词数（结果面板段落编辑，Plan 3 T8） */
    updateTranscript(recordId: string, doc: TranscriptDoc): Promise<RecordEntry>
    /** 记录页一次加载全部记录与材料（按 createdAt 倒序在渲染进程完成） */
    list(): Promise<LibrarySnapshot>
    /** 按记录 id 读取转写正文；记录或正文缺失返回 null（记录页「进入」用） */
    getTranscript(recordId: string): Promise<TranscriptDoc | null>
    /** 写材料分类（lesson / pre / other），返回更新后的材料 */
    setCategory(materialId: string, category: MaterialCategory): Promise<MaterialEntry>
    /**
     * 移除记录（记录页删除行）：默认仅移除索引，保留转写与导出文件；
     * deleteFiles=true 时连带删除本地导出文件与转写正文，返回实际删除数。
     */
    removeRecord(recordId: string, deleteFiles?: boolean): Promise<{ removedFiles: number }>
    /** 批量探测源文件存在性（断链徽标；一次 IPC 避免 N 次调用） */
    sourceStatus(paths: string[]): Promise<boolean[]>
    /** 在系统文件管理器中定位源文件（主进程校验路径存在） */
    revealSource(path: string): Promise<void>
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
    /** 启动后台下载（立即返回；进度经 onProgress 事件流） */
    download(id: ModelId): Promise<void>
    /** 打开文件对话框导入本地模型；取消返回 null，成功返回所选路径 */
    import(id: ModelId): Promise<string | null>
    /** 删除已安装模型文件（不存在时同样成功） */
    remove(id: ModelId): Promise<void>
    /** 订阅下载进度广播（模型管理器进度条），返回退订函数 */
    onProgress(cb: (event: ModelProgressEvent) => void): () => void
  }
  activity: {
    /** 学习活动聚合（日明细 + 总量 + 连续天数），由主进程现算并短缓存 */
    summary(): Promise<ActivitySummary>
  }
  week: {
    /** 本周抽题结果（首次读取即抽并持久化；同周幂等） */
    get(): Promise<WeekSet>
    /** 重抽本周任务并覆盖已存结果 */
    redraw(): Promise<WeekSet>
  }
  toolbox: {
    /** 启动一个媒体工具箱任务（立即返回 taskId，进度/结果经 onProgress 事件流） */
    run(input: ToolboxRunInput): Promise<ToolboxRunResult>
    /** 订阅任务进度广播（done 携带 outputPath 或 error），返回退订函数 */
    onProgress(cb: (event: ToolboxProgressEvent) => void): () => void
    /** 在系统文件管理器中定位输出文件（主进程校验路径存在） */
    reveal(path: string): Promise<void>
  }
  windowApi: {
    /** fire-and-forget：主进程校验枚举后对所有窗口同步原生标题栏按钮配色 */
    setTheme(mode: 'dark' | 'light'): void
  }
}
