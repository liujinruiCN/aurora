import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'
import type {
  OpenDialogOptions,
  OpenDialogReturnValue,
  SaveDialogOptions,
  SaveDialogReturnValue
} from 'electron'
import type { AppPaths, AppInfo, MigrateResult, StorageKind } from '@shared/ipc'
import { IPC } from '@shared/ipc'
import type { PracticeReportInput } from '@shared/practice'
import type { ModelId, ModelProgressEvent, ModelStatus } from '@shared/models'
import type { OutputFormat, RecognitionOptions } from '@shared/recognition'
import { OUTPUT_FORMATS } from '@shared/recognition'
import type { TranscriptDoc } from '@shared/transcript'
import { parseJson } from '@shared/transcript/parse-json'
import { ALL_MATERIAL_CATEGORIES, type MaterialCategory } from '@shared/library'
import { TTS_LANGUAGES } from '@shared/tts'
import type { WeekSet } from '@shared/weekset'
import {
  MAX_TRIM_SEC,
  TOOLBOX_FORMATS,
  TOOLBOX_SOURCE_EXTENSIONS,
  TOOLBOX_TASKS,
  type ToolboxOptions,
  type ToolboxTask
} from '@shared/toolbox'
import type { LibraryService } from './services/library'
import type { MediaService } from './services/media'
import type { CacheService } from './services/cache'
import { createRegistryOps, REG_VALUE_CLEANUP_OLD, REG_VALUE_DATA_ROOT, type RegistryOps } from './services/data-root'
import {
  migrateDirectory,
  migrateUserData,
  type UserDataMigrationInput,
  type UserDataMigrationResult
} from './services/migrate'
import { MODEL_CATALOG, type DownloadProgress } from './services/models'
import type { PracticeService } from './services/practice'
import type { RecognitionService } from './services/recognition'
import type { SettingsService } from './services/settings'
import type { StatsService } from './services/stats'
import type { ToolboxService } from './services/toolbox'
import type { WeekService } from './services/week'
import { sha256File, type TtsService } from './services/tts'

export type IpcHandleLike = {
  handle(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown): void
}

/** electron dialog 的最小结构（便于注入桩） */
export interface DialogLike {
  showOpenDialog(options: OpenDialogOptions): Promise<OpenDialogReturnValue>
}

export interface SettingsIpcDeps {
  /**
   * 主进程 → 所有窗口广播（settings:changed，Plan 6 T9）。
   * patch 成功后发送完整 settings；缺省不广播（IPC 单测场景）。
   */
  broadcast?: (channel: string, payload: unknown) => void
}

/**
 * settings:get / settings:patch。patch 成功后经 deps.broadcast 广播变更
 * （渲染层 store 订阅 settings:changed 同步；e2e 直接 patch onboardingDone
 * 亦经此通道让向导遮罩自动隐藏）。
 */
export function bindSettings(
  ipc: IpcHandleLike,
  svc: SettingsService,
  deps: SettingsIpcDeps = {}
): void {
  ipc.handle(IPC.settingsGet, () => svc.get())
  ipc.handle(IPC.settingsPatch, async (_event, partial) => {
    const next = await svc.patch(partial as never)
    deps.broadcast?.(IPC.settingsChanged, next)
    return next
  })
}

/** userData 迁移上下文（kind='userData' 必需）：当前实际使用的 userData 根（迁移源） */
export interface UserDataMigrateContext {
  /** 当前 userData 根（= app.getPath('userData')，注册表 override 已应用） */
  currentUserData: string
}

export interface SettingsMigrateDeps {
  /** 迁移成功后写 settings（copy completes BEFORE settings write） */
  settings: Pick<SettingsService, 'patch'>
  /** 原生目录选择框（生产 = electron dialog） */
  dialog: DialogLike
  /** 启动时解析出的「当前」目录（运行时服务实际使用的路径；仅 models/exports） */
  currentDirs: Record<Exclude<StorageKind, 'userData'>, string>
  /** 测试注入：递归复制实现（默认 services/migrate.migrateDirectory） */
  migrate?: (current: string, target: string) => Promise<number>
  /** Plan 7 R（Ruling W2）：userData 整树迁移上下文（缺省时 kind='userData' 拒绝） */
  userData?: UserDataMigrateContext
  /** 注册表写入端口（默认 services/data-root.createRegistryOps；测试注入假实现） */
  registry?: RegistryOps
  /** 测试注入：整树迁移实现（默认 services/migrate.migrateUserData） */
  migrateUserData?: (input: UserDataMigrationInput) => Promise<UserDataMigrationResult>
}

/**
 * settings:migrate（Plan 6 T6 / Ruling U2；Plan 7 R 以 kind='userData' 取代旧 dataRoot）：
 * kind 校验（models/exports/userData）→ 目录对话框（取消返回 `{canceled:true}`）→
 * - models/exports：migrateDirectory 校验（目标必须不存在或为空；同路径/子路径/文件目标拒绝）
 *   并递归复制 → 复制成功后才 patch settings.storage.<kind>Dir；
 * - userData：migrateUserData 整树复制当前 userData（含 aurora/ 子目录、旧 cache、导出、
 *   模型——不再有旧缓存并入特例，整树原样复制）+ 完整性抽查 → **全部成功后才写注册表**：
 *   先 `DataRoot`（新位置）后 `CleanupOld`（旧 userData，下次启动 fs.rm 清理）；
 *   不 patch settings（位置以注册表为准）；
 * 均返回 `{needRestart:true,target}`；复制/抽查失败直接拒绝，运行态与注册表均保持原状。
 * 复制失败时 migrate 实现会尽力删除本次创建/验证为空的目标目录（可重试）；
 * 复制成功后写 settings/注册表失败**不删除目标目录**——数据已完整复制，保留现场优先。
 */
export function bindSettingsMigrate(ipc: IpcHandleLike, deps: SettingsMigrateDeps): void {
  const migrate = deps.migrate ?? migrateDirectory
  const runUserDataMigration = deps.migrateUserData ?? migrateUserData
  ipc.handle(IPC.settingsMigrate, async (_event, payload): Promise<MigrateResult> => {
    const kind = ((payload ?? {}) as { kind?: unknown }).kind
    if (kind !== 'models' && kind !== 'exports' && kind !== 'userData') {
      throw new Error('invalid storage kind')
    }
    // userData 依赖在弹对话框前校验：配置缺失直接拒绝，不打扰用户
    const userDataContext = kind === 'userData' ? deps.userData : undefined
    if (kind === 'userData' && !userDataContext) throw new Error('user data migration unavailable')
    const result = await deps.dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (result.canceled || result.filePaths.length === 0) return { canceled: true }
    const target = result.filePaths[0]
    if (typeof target !== 'string' || target.length === 0) return { canceled: true }
    if (kind === 'userData' && userDataContext) {
      const { filesCopied } = await runUserDataMigration({
        currentUserData: userDataContext.currentUserData,
        target
      })
      // 顺序（Ruling W2，测试锁定）：整树复制 + 抽查全部成功后才写注册表；
      // DataRoot 先指新根，CleanupOld 记为旧 userData（下次启动清理）。注册表写失败
      // 仅告警（ops 内置 no-op），已复制的数据保留现场。
      const ops = deps.registry ?? createRegistryOps()
      ops.set(REG_VALUE_DATA_ROOT, target)
      ops.set(REG_VALUE_CLEANUP_OLD, userDataContext.currentUserData)
      return { canceled: false, needRestart: true, target, copiedFiles: filesCopied }
    }
    const dirKind = kind as Exclude<StorageKind, 'userData'>
    const copiedFiles = await migrate(deps.currentDirs[dirKind], target)
    await deps.settings.patch(
      kind === 'models'
        ? { storage: { modelsDir: target } }
        : { storage: { exportsDir: target } }
    )
    return { canceled: false, needRestart: true, target, copiedFiles }
  })
}

export function bindApp(ipc: IpcHandleLike, info: AppInfo): void {
  ipc.handle(IPC.appInfo, () => info)
}

/** relaunch/exit 的最小 app 结构（生产 = electron app；测试注入桩） */
export interface RelaunchLike {
  relaunch(): void
  exit(code: number): void
}

/**
 * app:relaunch（Rider v0.1.3）：userData 迁移成功后的自动重启——
 * `app.relaunch()` 排定新实例，`app.exit(0)` 立即优雅退出（不等窗口关闭流程，
 * 避免渲染层在退出前继续写旧位置）。无入参、无返回值语义（进程随即退出）。
 */
export function bindAppRelaunch(ipc: IpcHandleLike, app: RelaunchLike): void {
  ipc.handle(IPC.appRelaunch, () => {
    app.relaunch()
    app.exit(0)
  })
}

/**
 * cache:stat / cache:clear（Plan 6 T7 / Ruling U3）：设置页清除缓存。
 * 无入参；范围由 CacheService 固定为 cacheDir 下 tts/recognition 两临时子目录，
 * clear 删除内容后立即重建空目录，并返回清除前的统计量（freedBytes）。
 */
export function bindCache(ipc: IpcHandleLike, svc: Pick<CacheService, 'stat' | 'clear'>): void {
  ipc.handle(IPC.cacheStat, () => svc.stat())
  ipc.handle(IPC.cacheClear, () => svc.clear())
}

/** 标题栏覆盖层窗口最小结构（便于注入桩；生产 = BrowserWindow） */
export interface TitleBarWindowLike {
  isDestroyed(): boolean
  setTitleBarOverlay(options: { color: string; symbolColor: string; height: number }): void
  setBackgroundColor?(color: string): void
}

export interface WindowIpcDeps {
  /** 当前所有窗口（生产 = BrowserWindow.getAllWindows） */
  windows: () => TitleBarWindowLike[]
}

/** 覆盖层配色（与窗口创建参数、渲染层 tokens 对齐）：标题栏高 40px 不变 */
const TITLE_BAR_THEMES = {
  dark: { color: '#0B0C12', symbolColor: '#E7E9EE' },
  light: { color: '#F4F5FA', symbolColor: '#14161F' }
} as const

/**
 * window:theme（Plan 6 T2，issue #1 标题栏按钮主题适配）：
 * 渲染层主题切换后同步原生标题栏按钮配色——校验 mode 枚举 → 对每个存活窗口
 * setTitleBarOverlay（dark #0B0C12/#E7E9EE、light #F4F5FA/#14161F，height 40）
 * 并尽力 setBackgroundColor（失败只影响窗口底色，不阻塞标题栏下发）；已销毁窗口跳过。
 */
export function bindWindow(ipc: IpcHandleLike, deps: WindowIpcDeps): void {
  ipc.handle(IPC.windowTheme, (_event, payload) => {
    const mode = ((payload ?? {}) as { mode?: unknown }).mode
    if (mode !== 'dark' && mode !== 'light') throw new Error('invalid theme mode')
    const theme = TITLE_BAR_THEMES[mode]
    for (const win of deps.windows()) {
      if (win.isDestroyed()) continue
      win.setTitleBarOverlay({ color: theme.color, symbolColor: theme.symbolColor, height: 40 })
      try {
        win.setBackgroundColor?.(theme.color)
      } catch {
        // 背景色为尽力而为：窗口关闭竞态等失败不影响标题栏配色
      }
    }
  })
}

function assertPath(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !existsSync(value)) throw new Error('invalid path')
}

export function bindMedia(ipc: IpcHandleLike, svc: MediaService): void {
  ipc.handle(IPC.mediaProbe, (_event, path) => {
    assertPath(path)
    return svc.probe(path)
  })
  ipc.handle(IPC.mediaPeaks, (_event, path, buckets) => {
    assertPath(path)
    return svc.peaks(path, typeof buckets === 'number' ? buckets : undefined)
  })
  ipc.handle(IPC.mediaDecodePcm, (_event, path, targetSampleRate) => {
    assertPath(path)
    if (typeof targetSampleRate !== 'number' || !Number.isFinite(targetSampleRate)) {
      throw new Error('invalid sample rate')
    }
    return svc.decodePcm(path, targetSampleRate)
  })
}

/** 读取文本文件的注入点（默认 node:fs/promises readFile；测试可替换） */
export type ReadTextFile = (path: string, encoding: 'utf8') => Promise<string>

/** transcript:read —— 读取转写文件全文；路径校验与媒体 IPC 一致（string + existsSync） */
export function bindFiles(ipc: IpcHandleLike, readText: ReadTextFile): void {
  ipc.handle(IPC.transcriptRead, (_event, path) => {
    assertPath(path)
    return readText(path, 'utf8')
  })
}

const MEDIA_FILTERS = [
  { name: 'Audio', extensions: ['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac'] },
  { name: 'Video', extensions: ['mp4', 'webm', 'mov'] },
  { name: 'All Files', extensions: ['*'] }
]

const TRANSCRIPT_FILTERS = [{ name: 'Subtitles', extensions: ['srt', 'vtt', 'json'] }]

/**
 * Ruling Q18：识别页「选择文件」使用 any —— 音频+视频+图片+文本+字幕全枚举。
 * 后缀集合与 RecognitionService 的后端解析表保持一致（audio/video → stt、image → ocr、text → text）。
 */
const ANY_FILTERS = [
  {
    name: 'Audio',
    extensions: ['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'ape', 'wma']
  },
  { name: 'Video', extensions: ['mp4', 'webm', 'mov', 'mkv', 'avi'] },
  { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tiff', 'tif'] },
  { name: 'Text & Subtitles', extensions: ['txt', 'md', 'json', 'srt', 'vtt'] },
  { name: 'All Files', extensions: ['*'] }
]

function filtersFor(kind: unknown): OpenDialogOptions['filters'] | null {
  if (kind === 'media') return MEDIA_FILTERS
  if (kind === 'transcript') return TRANSCRIPT_FILTERS
  if (kind === 'any') return ANY_FILTERS
  return null
}

/** dialog:open —— 原生文件选择框；取消时返回空数组 */
export function bindDialog(ipc: IpcHandleLike, dialog: DialogLike): void {
  ipc.handle(IPC.dialogOpen, async (_event, kind) => {
    const filters = filtersFor(kind)
    if (!filters) throw new Error('invalid dialog kind')
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters
    })
    return result.canceled ? [] : result.filePaths
  })
}

/** 保存对话框的最小结构（便于注入桩） */
export interface SaveDialogLike {
  showSaveDialog(options: SaveDialogOptions): Promise<SaveDialogReturnValue>
}

export interface SaveDialogDeps {
  /** app.isPackaged —— 打包后测试钩子一律失效 */
  isPackaged: boolean
  /** 测试钩子：未打包且非空时跳过对话框，直接写入该路径 */
  testPath: string | undefined
  dialog: SaveDialogLike
  writeText: (path: string, content: string) => Promise<void>
}

const SAVE_FILTERS = [
  { name: 'Subtitles', extensions: ['srt', 'vtt'] },
  { name: 'JSON', extensions: ['json'] },
  { name: 'Text', extensions: ['txt'] },
  { name: 'All Files', extensions: ['*'] }
]

/**
 * dialog:save —— 导出文本文件：生产走 showSaveDialog + writeFile(utf8)；
 * 未打包且设置 AURORA_DIALOG_SAVE_PATH 时短路到该路径（e2e 测试钩子，无对话框）。
 * 取消返回 null，成功返回实际保存路径。
 */
export function bindDialogSave(ipc: IpcHandleLike, deps: SaveDialogDeps): void {
  ipc.handle(IPC.dialogSave, async (_event, payload) => {
    const raw = (payload ?? {}) as Partial<{ defaultName: unknown; content: unknown }>
    const defaultName = raw.defaultName
    const content = raw.content
    if (typeof defaultName !== 'string' || defaultName.length === 0 || typeof content !== 'string') {
      throw new Error('invalid save payload')
    }
    let target: string
    if (!deps.isPackaged && deps.testPath) {
      target = deps.testPath
    } else {
      const result = await deps.dialog.showSaveDialog({
        defaultPath: defaultName,
        filters: SAVE_FILTERS
      })
      if (result.canceled || !result.filePath) return null
      target = result.filePath
    }
    await deps.writeText(target, content)
    return target
  })
}

/** practice:report —— 练习上报；payload 校验后交给服务持久化 */
export function bindPractice(ipc: IpcHandleLike, svc: PracticeService): void {
  ipc.handle(IPC.practiceReport, (_event, payload) => {
    const raw = (payload ?? {}) as Partial<Record<keyof PracticeReportInput, unknown>>
    const { mediaPath, listenedMs, durationMs } = raw
    if (typeof mediaPath !== 'string' || mediaPath.length === 0) {
      throw new Error('invalid practice payload')
    }
    if (typeof listenedMs !== 'number' || !Number.isFinite(listenedMs) || listenedMs < 0) {
      throw new Error('invalid practice payload')
    }
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) {
      throw new Error('invalid practice payload')
    }
    return svc.report({ mediaPath, listenedMs, durationMs })
  })
}

const RECOGNITION_BACKENDS = new Set(['auto', 'text', 'stt', 'ocr'])

function isOutputFormat(value: unknown): value is OutputFormat {
  return typeof value === 'string' && (OUTPUT_FORMATS as readonly string[]).includes(value)
}

/**
 * recognition:start 的运行时校验：IPC 边界可能收到类型系统之外的任意值。
 * 布尔开关与输出格式严格校验（不静默补默认值，避免 UI 与后端选项口径漂移）；
 * wordSplit 为可选布尔（缺省 = 自然句成段，issue #8）。
 */
function assertRecognitionOptions(value: unknown): asserts value is RecognitionOptions {
  const fail = (): never => {
    throw new Error('invalid recognition options')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail()
  const raw = value as Record<string, unknown>
  if (typeof raw['engine'] !== 'string' || raw['engine'].length === 0) fail()
  if (typeof raw['language'] !== 'string') fail()
  if (typeof raw['backend'] !== 'string' || !RECOGNITION_BACKENDS.has(raw['backend'])) fail()
  for (const flag of ['diarize', 'timestamps', 'markUncertain', 'punctuation', 'normalizeText']) {
    if (typeof raw[flag] !== 'boolean') fail()
  }
  if (raw['wordSplit'] !== undefined && typeof raw['wordSplit'] !== 'boolean') fail()
  const outputs = raw['outputs']
  if (!Array.isArray(outputs) || !outputs.every(isOutputFormat)) fail()
}

export interface RecognitionIpcDeps {
  service: RecognitionService
}

/**
 * 识别 IPC（Plan 3 T5）：start/cancel/engines。
 * 事件不走 invoke，而由主进程在识别服务 emit 中广播 `recognition:event`。
 */
export function bindRecognition(ipc: IpcHandleLike, deps: RecognitionIpcDeps): void {
  ipc.handle(IPC.recognitionStart, (_event, payload) => {
    const raw = (payload ?? {}) as Partial<Record<'path' | 'options', unknown>>
    assertPath(raw.path)
    assertRecognitionOptions(raw.options)
    return deps.service.enqueue({ path: raw.path, options: raw.options })
  })
  ipc.handle(IPC.recognitionCancel, (_event, jobId) => {
    if (typeof jobId !== 'string' || jobId.length === 0) throw new Error('invalid job id')
    deps.service.cancel(jobId)
  })
  ipc.handle(IPC.recognitionEngines, () => deps.service.engines())
}

/** 文件管理器最小结构（便于注入桩） */
export interface ShellLike {
  showItemInFolder(path: string): void
}

/**
 * recognition:revealOutputs（Plan 3 T8）：结果面板「定位」——
 * 校验路径存在后交给 shell.showItemInFolder（不等待，同步返回）。
 */
export function bindRecognitionReveal(ipc: IpcHandleLike, shell: ShellLike): void {
  ipc.handle(IPC.recognitionRevealOutputs, (_event, path) => {
    assertPath(path)
    shell.showItemInFolder(path)
  })
}

/**
 * library:updateTranscript（Plan 3 T8 消费，本任务先注册）：
 * doc 经 shared parseJson 严格校验（含词级 uncertain 保留）后覆盖写。
 */
export function bindLibraryUpdate(ipc: IpcHandleLike, library: LibraryService): void {
  ipc.handle(IPC.libraryUpdateTranscript, (_event, recordId, doc) => {
    if (typeof recordId !== 'string' || recordId.length === 0) {
      throw new Error('invalid record id')
    }
    const text = JSON.stringify(doc)
    if (typeof text !== 'string') throw new Error('invalid transcript json')
    const parsed: TranscriptDoc = parseJson(text)
    return library.updateTranscript(recordId, parsed)
  })
}

function isMaterialCategory(value: unknown): value is MaterialCategory {
  // 放行新枚举 + 旧值（旧值由 LibraryService.setCategory 归一化，R6）
  return typeof value === 'string' && (ALL_MATERIAL_CATEGORIES as readonly string[]).includes(value)
}

/** 从对象 payload 中取非空字符串字段（IPC 边界可能收到任意值） */
function readIdField(payload: unknown, field: string, label: string): string {
  const raw = (payload ?? {}) as Record<string, unknown>
  const value = raw[field]
  if (typeof value !== 'string' || value.length === 0) throw new Error(`invalid ${label}`)
  return value
}

export interface LibraryQueryDeps {
  library: LibraryService
  shell: ShellLike
}

/**
 * 记录页 IPC（Plan 3 T9）：
 * - `library:list` 单次返回 records+materials 快照（渲染进程本地排序/分组）；
 * - `library:getTranscript` 正文回读，「进入」提词器用（缺失返回 null）；
 * - `library:setCategory` / `library:removeRecord` 写操作（枚举/ID 严格校验）；
 * - `library:sourceStatus` 批量存在性探测（断链徽标，避免 N 次 IPC）；
 * - `library:revealSource` 校验路径存在后 shell.showItemInFolder。
 */
export function bindLibraryQueries(ipc: IpcHandleLike, deps: LibraryQueryDeps): void {
  ipc.handle(IPC.libraryList, async () => ({
    records: await deps.library.listRecords(),
    materials: await deps.library.listMaterials()
  }))
  ipc.handle(IPC.libraryGetTranscript, (_event, payload) => {
    const recordId = readIdField(payload, 'recordId', 'record id')
    return deps.library.getTranscript(recordId)
  })
  ipc.handle(IPC.librarySetCategory, (_event, payload) => {
    const materialId = readIdField(payload, 'materialId', 'material id')
    const category = ((payload ?? {}) as { category?: unknown }).category
    if (!isMaterialCategory(category)) throw new Error('invalid category')
    return deps.library.setCategory(materialId, category)
  })
  ipc.handle(IPC.libraryRemoveRecord, (_event, payload) => {
    const recordId = readIdField(payload, 'recordId', 'record id')
    // Plan 6 T5：deleteFiles 可选布尔（缺省 false）；非布尔值在边界拒绝
    const deleteFiles = ((payload ?? {}) as { deleteFiles?: unknown }).deleteFiles
    if (deleteFiles !== undefined && typeof deleteFiles !== 'boolean') {
      throw new Error('invalid deleteFiles')
    }
    return deps.library.removeRecord(recordId, { deleteFiles: deleteFiles === true })
  })
  ipc.handle(IPC.librarySourceStatus, (_event, payload) => {
    const paths = ((payload ?? {}) as { paths?: unknown }).paths
    if (!Array.isArray(paths) || !paths.every((path) => typeof path === 'string')) {
      throw new Error('invalid paths')
    }
    return paths.map((path) => existsSync(path))
  })
  ipc.handle(IPC.libraryRevealSource, (_event, payload) => {
    const path = ((payload ?? {}) as { path?: unknown }).path
    assertPath(path)
    deps.shell.showItemInFolder(path)
  })
}

/** 模型列表的最小结构（ModelManager 子集，便于注入桩） */
export interface ModelLister {
  list(): Promise<ModelStatus[]>
}

/** 模型写操作（设置页模型管理器；可缺省，缺省时对应 IPC 拒绝） */
export interface ModelsIpcActions {
  download(id: ModelId, onProgress?: (p: DownloadProgress) => void): Promise<void>
  importLocal(id: ModelId, filePath: string): Promise<void>
  remove(id: ModelId): Promise<void>
}

export interface ModelsIpcDeps {
  /** 主进程 → 所有窗口广播（BrowserWindow.getAllWindows()） */
  broadcast?: (channel: string, payload: unknown) => void
  /** models:import 的文件选择框 */
  dialog?: DialogLike
}

const MODEL_FILE_FILTERS = [
  { name: 'Model files', extensions: ['onnx', 'bin', 'bz2'] },
  { name: 'All Files', extensions: ['*'] }
]

const MODEL_IDS = new Set<string>(MODEL_CATALOG.map((entry) => entry.id))

/** 模型 id 严格校验：只放行 catalog 中的 id */
function readModelId(payload: unknown): ModelId {
  const id = ((payload ?? {}) as { id?: unknown }).id
  if (typeof id !== 'string' || !MODEL_IDS.has(id)) throw new Error('invalid model id')
  return id as ModelId
}

/**
 * 模型资产 IPC（Plan 4 T7）：
 * - `models:list` 状态快照（识别页/设置页共用）；
 * - `models:download` fire-and-forget 启动，进度经 `models:progress` 广播
 *   （`{id, received, total}`，结束时 `done:true`，失败附 `error`）；
 *   进度按整数百分比节流（total 未知时无法换算，照常广播）；
 *   同一 id 已有下载在途 → 拒绝（避免并发互踩 .part / 解包目录）；
 * - `models:import` 打开文件框 → importLocal（取消返回 null）；
 * - `models:remove` 删除已安装文件。
 */
export function bindModels(
  ipc: IpcHandleLike,
  models: ModelLister & Partial<ModelsIpcActions>,
  deps: ModelsIpcDeps = {}
): void {
  /** 在途下载 id（settle 后清除） */
  const inFlight = new Set<ModelId>()
  ipc.handle(IPC.modelsList, () => models.list())
  ipc.handle(IPC.modelsDownload, (_event, payload) => {
    const id = readModelId(payload)
    const download = models.download
    if (!download) throw new Error('model download unavailable')
    if (inFlight.has(id)) throw new Error('download already in progress')
    inFlight.add(id)
    const emit = (event: ModelProgressEvent): void => deps.broadcast?.(IPC.modelsProgress, event)
    let last: DownloadProgress = { received: 0, total: null }
    let lastPercent = -1
    const onProgress = (progress: DownloadProgress): void => {
      last = progress
      if (progress.total !== null && progress.total > 0) {
        // 整数百分比未变化 → 节流（高频 chunk 事件不重复广播）
        const percent = Math.floor((progress.received * 100) / progress.total)
        if (percent === lastPercent) return
        lastPercent = percent
      }
      emit({ id, received: progress.received, total: progress.total })
    }
    let pending: Promise<void>
    try {
      pending = download.call(models, id, onProgress)
    } catch (err) {
      inFlight.delete(id)
      throw err
    }
    void pending
      .then(() => emit({ id, received: last.received, total: last.total, done: true }))
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        emit({ id, received: last.received, total: last.total, done: true, error: message })
      })
      .finally(() => {
        inFlight.delete(id)
      })
  })
  ipc.handle(IPC.modelsImport, async (_event, payload) => {
    const id = readModelId(payload)
    const importLocal = models.importLocal
    if (!importLocal || !deps.dialog) throw new Error('model import unavailable')
    const result = await deps.dialog.showOpenDialog({
      properties: ['openFile'],
      filters: MODEL_FILE_FILTERS
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const filePath = result.filePaths[0]
    if (filePath === undefined) return null
    await importLocal.call(models, id, filePath)
    return filePath
  })
  ipc.handle(IPC.modelsRemove, async (_event, payload) => {
    const id = readModelId(payload)
    const remove = models.remove
    if (!remove) throw new Error('model remove unavailable')
    await remove.call(models, id)
  })
}

/** 打开目录用 shell 最小结构（便于注入桩） */
export interface ShellOpenPathLike {
  openPath(path: string): Promise<string>
}

export interface AppPathsDeps {
  paths: AppPaths
  shell: ShellOpenPathLike
  /** 打开前确保目录存在（默认由 main 注入 fs.mkdir recursive） */
  mkdir?: (path: string) => Promise<void>
}

/**
 * 存储设置 IPC（Plan 4 T7）：
 * - `app:paths` 返回模型/导出/用户数据目录；
 * - `app:openDir` 仅放行这三个已知目录（白名单，防任意路径打开），先建目录再 shell.openPath；
 *   openPath 以非空错误串表示失败 → 抛出，让渲染进程 toast 提示（不静默吞掉）。
 */
export function bindAppPaths(ipc: IpcHandleLike, deps: AppPathsDeps): void {
  const allowed = new Set<string>(Object.values(deps.paths))
  ipc.handle(IPC.appPaths, () => deps.paths)
  ipc.handle(IPC.appOpenDir, async (_event, path) => {
    if (typeof path !== 'string' || !allowed.has(path)) throw new Error('invalid dir')
    if (deps.mkdir) await deps.mkdir(path)
    const error = await deps.shell.openPath(path)
    if (typeof error === 'string' && error.length > 0) throw new Error(error)
  })
}

/** activity:summary —— 学习活动聚合视图（Plan 4 T1，服务内 2s 缓存） */
export function bindStats(ipc: IpcHandleLike, svc: StatsService): void {
  ipc.handle(IPC.activitySummary, () => svc.summary())
}

/**
 * week:get / week:redraw —— 每周抽题（Plan 4 T2）：
 * get 同周幂等（首次即抽并持久化），redraw 覆盖重抽；材料不足由结果缺口表达，绝不抛错。
 */
export function bindWeek(ipc: IpcHandleLike, svc: WeekService): void {
  ipc.handle(IPC.weekGet, (): Promise<WeekSet> => svc.get())
  ipc.handle(IPC.weekRedraw, (): Promise<WeekSet> => svc.redraw())
}

const TOOLBOX_EXTENSIONS = new Set<string>(TOOLBOX_SOURCE_EXTENSIONS)

/** 按任务校验 options：convert/extract 需合法 targetFormat；trim 需 0≤start<end≤86400 */
function assertToolboxOptions(task: ToolboxTask, value: unknown): ToolboxOptions {
  if (value === undefined) value = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('invalid toolbox options')
  }
  const raw = value as Record<string, unknown>
  if (task === 'convert' || task === 'extract') {
    const format = raw['targetFormat']
    if (
      typeof format !== 'string' ||
      !(TOOLBOX_FORMATS as readonly string[]).includes(format)
    ) {
      throw new Error('invalid target format')
    }
    return { targetFormat: format as ToolboxOptions['targetFormat'] }
  }
  if (task === 'trim') {
    const start = raw['startSec']
    const end = raw['endSec']
    if (
      typeof start !== 'number' ||
      !Number.isFinite(start) ||
      typeof end !== 'number' ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= end ||
      end > MAX_TRIM_SEC
    ) {
      throw new Error('invalid trim range')
    }
    return { startSec: start, endSec: end }
  }
  // loudnorm 无参数
  return {}
}

export interface ToolboxIpcDeps {
  service: ToolboxService
  /** 主进程 → 所有窗口广播（BrowserWindow.getAllWindows()） */
  broadcast: (channel: string, payload: unknown) => void
  /** toolbox:reveal 的 shell.showItemInFolder（测试可注入桩） */
  shell: ShellLike
  /** 测试注入：taskId 生成（默认 randomUUID） */
  taskIdGen?: () => string
}

/**
 * 媒体工具箱 IPC（Plan 5 T1）：
 * - `toolbox:run` 校验任务/路径存在性/后缀白名单/参数边界后异步启动，
 *   立即返回 `{taskId}`；进度与结果经 `toolbox:progress` 广播
 *   （`{taskId, progress}`，结束时 done:true + outputPath 或 error）；
 * - 同时仅放行一个任务（避免 ffmpeg 并发互踩输出目录）；
 * - `toolbox:reveal` 校验路径存在后 shell.showItemInFolder。
 */
export function bindToolbox(ipc: IpcHandleLike, deps: ToolboxIpcDeps): void {
  let inFlight = false
  const taskIdGen = deps.taskIdGen ?? randomUUID

  ipc.handle(IPC.toolboxRun, (_event, payload) => {
    const raw = (payload ?? {}) as Partial<Record<'task' | 'path' | 'options', unknown>>
    const task = raw.task
    if (typeof task !== 'string' || !(TOOLBOX_TASKS as readonly string[]).includes(task)) {
      throw new Error('invalid toolbox task')
    }
    assertPath(raw.path)
    const ext = extname(raw.path).slice(1).toLowerCase()
    if (!TOOLBOX_EXTENSIONS.has(ext)) throw new Error('unsupported file type')
    const options = assertToolboxOptions(task as ToolboxTask, raw.options)
    if (inFlight) throw new Error('toolbox task already running')

    inFlight = true
    const taskId = taskIdGen()
    const input = { task: task as ToolboxTask, path: raw.path, options }
    const emit = (event: { progress: number; done?: boolean; error?: string; outputPath?: string }): void => {
      deps.broadcast(IPC.toolboxProgress, { taskId, ...event })
    }
    void deps.service
      .run(input, { onProgress: (progress) => emit({ progress }) })
      .then((result) => emit({ progress: 1, done: true, outputPath: result.outputPath }))
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        emit({ progress: 0, done: true, error: message })
      })
      .finally(() => {
        inFlight = false
      })
    return { taskId }
  })

  ipc.handle(IPC.toolboxReveal, (_event, path) => {
    assertPath(path)
    deps.shell.showItemInFolder(path)
  })
}

const TTS_MAX_TEXT_CHARS = 20000
const TTS_TITLE_MAX_CHARS = 40

/** 缺省标题：文本首行截断 40 字符；空行回退 'TTS' */
function defaultTtsTitle(text: string): string {
  const firstLine = (text.split(/\r?\n/, 1)[0] ?? '').trim()
  const title = [...firstLine].slice(0, TTS_TITLE_MAX_CHARS).join('')
  return title.length > 0 ? title : 'TTS'
}

export interface TtsIpcDeps {
  service: TtsService
  library: LibraryService
  /** 测试注入：wav 流式哈希（默认 node:crypto sha256） */
  hashFile?: (path: string) => Promise<string>
}

/**
 * tts:synthesize（Plan 3 T6）：文本材料合成闭环——
 * 校验 payload → provider 合成 wav → sha256(wav) 作为 mediaHash →
 * 材料库注册（sourceType 'tts'，engine 'text'，文本指纹去重与识别结果同规则）。
 * 返回注册结果 + 合成出的 wav 路径（提词器直接播放）。
 */
export function bindTts(ipc: IpcHandleLike, deps: TtsIpcDeps): void {
  const hashFile = deps.hashFile ?? sha256File
  ipc.handle(IPC.ttsSynthesize, async (_event, payload) => {
    const raw = (payload ?? {}) as Partial<Record<'text' | 'language' | 'titleHint', unknown>>
    const text = raw.text
    if (
      typeof text !== 'string' ||
      text.trim().length === 0 ||
      text.length > TTS_MAX_TEXT_CHARS
    ) {
      throw new Error('invalid tts text')
    }
    const language = raw.language
    if (typeof language !== 'string' || !(TTS_LANGUAGES as readonly string[]).includes(language)) {
      throw new Error('invalid tts language')
    }
    if (raw.titleHint !== undefined && typeof raw.titleHint !== 'string') {
      throw new Error('invalid tts title')
    }
    const synth = await deps.service.synthesize(text, { language })
    const mediaHash = await hashFile(synth.wavPath)
    const titleHint =
      typeof raw.titleHint === 'string' && raw.titleHint.trim().length > 0
        ? raw.titleHint.trim()
        : defaultTtsTitle(text)
    const registered = await deps.library.registerResult({
      sourcePath: synth.wavPath,
      sourceType: 'tts',
      mediaHash,
      doc: synth.doc,
      engine: 'text',
      language,
      durationMs: synth.durationMs,
      titleHint
    })
    // T8：doc 随结果返回，「TTS 合成后练习」直接 openTranscript（词级时间已就绪）；
    // Plan 4 T6 / R5：sherpa worker 失败降级 SAPI 时透传 degraded 标记（UI 提示）
    return {
      ...registered,
      outputWavPath: synth.wavPath,
      doc: synth.doc,
      ...(synth.degraded === undefined ? {} : { degraded: synth.degraded })
    }
  })
}
