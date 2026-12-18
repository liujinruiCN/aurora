import { create } from 'zustand'
import type { MaterialEntry, RecordEntry } from '@shared/library'
import type { ModelStatus } from '@shared/models'
import type { TranscriptDoc } from '@shared/transcript'
import type {
  DiarizationStatus,
  EngineId,
  EngineStatus,
  JobEvent,
  JobPhase,
  OutputFormat,
  RecognitionOptions
} from '@shared/recognition'
import { OUTPUT_FORMATS } from '@shared/recognition'

/** 拖入/选择文件的种类（决定默认引擎与展示） */
export type FileKind = 'audio' | 'video' | 'image' | 'text' | 'unknown'

export interface RecognizeFile {
  path: string
  /** 文件名（含扩展名） */
  name: string
  /** 字节数；系统对话框选择时未知，记 0（UI 隐藏大小） */
  size: number
  kind: FileKind
}

/**
 * 引擎下拉项：后端 recognition:engines（可用性真相）+ models:list 资产提示。
 * whisper-* / sherpa ASR（sensevoice、paraformer-zh）的模型文件探测不在 engines 端点内，
 * 用 modelPresent 补充展示（缺失时 params-panel 显示本地化 modelHint）。
 */
export interface EngineMeta extends EngineStatus {
  modelPresent?: boolean
}

export interface RecognizeJob {
  id: string
  phase: JobPhase
  progress: number
}

export interface RecognizeResult {
  record: RecordEntry
  material: MaterialEntry
  isNewMaterial: boolean
  outputs: string[]
  /** done 事件携带的后处理正文；段落编辑 / 送入提词器的唯一数据源（T8） */
  doc: TranscriptDoc | null
}

export type ToastMessage = 'done' | 'canceled'

export interface RecognizeToast {
  /** i18n 键后缀：页面渲染 recognize.toast.<message> */
  message: ToastMessage
  variant: 'success' | 'info'
  /** done 且 isNewMaterial === false：页面附加「同文材料已存在，本次仅记录活动」 */
  duplicate: boolean
}

export interface RecognizeState {
  file: RecognizeFile | null
  options: RecognitionOptions
  engines: EngineMeta[]
  /** 说话人分离可用性（recognition:engines 附带；模型就绪才可开启，Plan 6 T4） */
  diarization: DiarizationStatus
  /** 用户手动改过 diarize 开关（本次会话内尊重用户选择，不再按模型可用性覆盖默认） */
  diarizeTouched: boolean
  job: RecognizeJob | null
  result: RecognizeResult | null
  error: string | null
  toast: RecognizeToast | null

  /** 页面挂载：订阅一次识别事件广播 + 加载引擎可用性 */
  init(): Promise<void>
  loadEngines(): Promise<void>
  setFile(file: RecognizeFile | null): void
  patchOptions(partial: Partial<RecognitionOptions>): void
  /** 说话人分离开关（Ruling U6：模型就绪时默认开；手动切换后本会话不再自动改） */
  setDiarize(checked: boolean): void
  start(): Promise<void>
  cancel(): Promise<void>
  /** 段落编辑落库后回写：新正文 + 主进程返回的记录（wordCount 已同步）；无结果时 no-op */
  setResultDoc(doc: TranscriptDoc, record: RecordEntry): void
  reset(): void
  setError(message: string | null): void
  clearError(): void
  dismissToast(): void
}

export const DEFAULT_RECOGNITION_OPTIONS: RecognitionOptions = {
  engine: 'whisper-base',
  language: 'auto',
  backend: 'auto',
  diarize: false,
  timestamps: true,
  markUncertain: true,
  punctuation: true,
  normalizeText: true,
  outputs: ['txt', 'srt'],
  // Plan 6 T3 / issue #8：默认自然句成段；词级切分仅显式开启
  wordSplit: false
}

/**
 * 启动窗口派生态：job 已建立但 recognition.start 尚未返回 jobId（id 为空）。
 * 此期间取消/换文件无效（cancel 会拒绝空 id），UI 据此禁用取消按钮。
 */
export function isStarting(state: Pick<RecognizeState, 'job'>): boolean {
  return state.job !== null && state.job.id === ''
}

/** 订阅启动窗口派生状态（避免组件内重复写 job.id === '' 的判断） */
export function useRecognizeStarting(): boolean {
  return useRecognizeStore(isStarting)
}

const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'ape', 'wma'])
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi'])
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tiff', 'tif'])
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'json', 'srt', 'vtt'])

/** 扩展名 → 文件种类（与主进程 RecognitionService 的后端解析表同口径） */
export function fileKindOf(path: string): FileKind {
  const ext = path.toLowerCase().split('.').pop() ?? ''
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio'
  if (VIDEO_EXTENSIONS.has(ext)) return 'video'
  if (IMAGE_EXTENSIONS.has(ext)) return 'image'
  if (TEXT_EXTENSIONS.has(ext)) return 'text'
  return 'unknown'
}

/** 路径取文件名（Windows/Unix 分隔符均支持） */
export function baseNameOf(path: string): string {
  const segments = path.split(/[\\/]/)
  return segments[segments.length - 1] ?? path
}

/** 文件种类 → 兼容引擎（首项为默认）；unknown 无限定 */
const KIND_ENGINES: Record<Exclude<FileKind, 'unknown'>, readonly [EngineId, ...EngineId[]]> = {
  audio: ['whisper-base', 'whisper-small', 'sensevoice', 'paraformer-zh'],
  video: ['whisper-base', 'whisper-small', 'sensevoice', 'paraformer-zh'],
  image: ['ocr'],
  text: ['text']
}

const clamp01 = (value: number): number =>
  Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 1)

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** 模块级事件订阅句柄（单例守卫：识别服务是单并发广播，页面反复挂载不重复订阅） */
let detachEvents: (() => void) | null = null

export const useRecognizeStore = create<RecognizeState>((set, get) => {
  function handleEvent(event: JobEvent): void {
    const current = get().job
    // 无事可做 / 非本次任务的事件（start() 尚未拿到 jobId 时 id 为空，照单接收）
    if (current === null) return
    if (current.id !== '' && current.id !== event.jobId) return

    if (event.phase === 'done') {
      if (!event.record || !event.material) {
        set({ job: null, error: 'done event missing result payload' })
        return
      }
      set({
        job: null,
        result: {
          record: event.record,
          material: event.material,
          isNewMaterial: event.isNewMaterial !== false,
          outputs: event.outputs ?? [],
          doc: event.doc ?? null
        },
        toast: { message: 'done', variant: 'success', duplicate: event.isNewMaterial === false }
      })
      return
    }

    if (event.phase === 'error') {
      if (event.error === 'canceled') {
        // 取消不是失败：清任务、给 info toast，不写 error
        set({ job: null, toast: { message: 'canceled', variant: 'info', duplicate: false } })
        return
      }
      set({ job: null, error: event.error ?? 'unknown error', toast: null })
      return
    }

    set({ job: { id: event.jobId, phase: event.phase, progress: clamp01(event.progress) } })
  }

  function ensureSubscribed(): void {
    if (detachEvents !== null) return
    detachEvents = window.aurora.recognition.onEvent(handleEvent)
  }

  return {
    file: null,
    options: { ...DEFAULT_RECOGNITION_OPTIONS },
    engines: [],
    diarization: { available: false },
    diarizeTouched: false,
    job: null,
    result: null,
    error: null,
    toast: null,

    async init() {
      ensureSubscribed()
      await get().loadEngines()
    },

    async loadEngines() {
      try {
        const [payload, models] = await Promise.all([
          window.aurora.recognition.engines(),
          // 资产提示是增强信息：失败不阻塞引擎列表
          window.aurora.models.list().catch((): ModelStatus[] => [])
        ])
        const statuses = payload.engines
        // catalog 模型引擎（whisper-* + sherpa ASR）用同一份 models.list 探测资产
        const modelPresence = new Map<string, boolean>(
          models
            .filter((m) => m.kind === 'whisper' || m.kind === 'asr')
            .map((m) => [m.id, m.present])
        )
        const current = get()
        // Ruling U6：说话人分离默认开（模型就绪时）；用户本会话手动切换过则不覆盖
        const options = current.diarizeTouched
          ? current.options
          : { ...current.options, diarize: payload.diarization.available }
        set({
          engines: statuses.map((status) =>
            status.id.startsWith('whisper-') ||
            status.id === 'sensevoice' ||
            status.id === 'paraformer-zh'
              ? { ...status, modelPresent: modelPresence.get(status.id) ?? false }
              : { ...status }
          ),
          diarization: payload.diarization,
          options
        })
      } catch (err) {
        set({ error: errorMessage(err) })
      }
    },

    setFile(file) {
      if (file === null) {
        set({ file: null })
        return
      }
      const next: Partial<RecognizeState> = { file, result: null, error: null, toast: null }
      if (file.kind !== 'unknown' && !KIND_ENGINES[file.kind].includes(get().options.engine)) {
        // 引擎与输入类型不匹配会被后端拒绝：换文件时自动切到兼容引擎
        next.options = { ...get().options, engine: KIND_ENGINES[file.kind][0] }
      }
      set(next)
    },

    patchOptions(partial) {
      const patch: Partial<RecognitionOptions> = { ...partial }
      if (partial.outputs) {
        const wanted = new Set<OutputFormat>(partial.outputs)
        patch.outputs = OUTPUT_FORMATS.filter((format) => wanted.has(format))
      }
      set({ options: { ...get().options, ...patch } })
    },

    setDiarize(checked) {
      set({ diarizeTouched: true, options: { ...get().options, diarize: checked } })
    },

    async start() {
      const { file, job, options } = get()
      if (file === null || job !== null) return
      // 页面挂载已 init 订阅；此处再保证一次（单例守卫，重复调用无副作用）
      ensureSubscribed()
      // 先进入「启动中」态（id 未知）：首个事件可能在 invoke 返回前到达
      set({
        job: { id: '', phase: 'preprocess', progress: 0 },
        result: null,
        error: null,
        toast: null
      })
      try {
        const { jobId } = await window.aurora.recognition.start({ path: file.path, options })
        const current = get().job
        // 任务可能在 invoke 返回前就已完成/失败（已被事件清空），不再回写
        if (current !== null && current.id === '') set({ job: { ...current, id: jobId } })
      } catch (err) {
        set({ job: null, error: errorMessage(err) })
      }
    },

    async cancel() {
      const { job } = get()
      if (job === null || job.id === '') return
      try {
        await window.aurora.recognition.cancel(job.id)
      } catch (err) {
        set({ error: errorMessage(err) })
      }
    },

    setResultDoc(doc, record) {
      const result = get().result
      if (result === null) return
      set({ result: { ...result, doc, record } })
    },

    reset() {
      set({ job: null, result: null, error: null, toast: null })
    },

    setError(message) {
      set({ error: message })
    },

    clearError() {
      set({ error: null })
    },

    dismissToast() {
      set({ toast: null })
    }
  }
})
