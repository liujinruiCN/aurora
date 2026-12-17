/**
 * 模型资产契约（主进程 ModelManager 与渲染进程识别页/设置页共用）。
 * 下载/导入/移除属于设置页能力（识别页只展示可用性提示）。
 */

/** 可管理模型 id（MODEL_CATALOG 键） */
export type ModelId = 'whisper-base' | 'tts-melo' | 'sensevoice' | 'paraformer-zh'

/** 模型用途分类 */
export type ModelKind = 'whisper' | 'tts' | 'asr'

/** 模型文件状态（list() 一项） */
export interface ModelStatus {
  id: ModelId
  kind: ModelKind
  fileName: string
  /** 期望落盘绝对路径（modelsDir 下） */
  path: string
  /** 文件是否存在且大小可读 */
  present: boolean
  sizeBytes: number | null
  mtimeMs: number | null
}

/**
 * catalog 静态元数据（渲染进程展示名称/大小/类型）。
 * 主进程 MODEL_CATALOG 以同一份 meta 为底叠加下载源，避免两边漂移。
 */
export interface ModelCatalogMeta {
  id: ModelId
  kind: ModelKind
  /** 单文件模型：落盘文件名；归档模型：目录内主文件（激活探测基准） */
  fileName: string
  /** catalog 预期体积（字节）；归档模型为归档压缩包大小 */
  bytes: number
  /**
   * 目录型资产（多文件归档，如 ASR 模型 / TTS 语音包）：解包落盘目录名（modelsDir 下）。
   * 缺省 = 单文件平铺在 modelsDir。归档目标目录按条目配置（如 tts-melo → tts-zh）。
   */
  dirName?: string
  /** R4 可选模型：体积大、按需下载（UI 标注「可选」，不默认推荐） */
  optional?: boolean
}

export const MODEL_CATALOG_META: readonly ModelCatalogMeta[] = [
  { id: 'whisper-base', kind: 'whisper', fileName: 'ggml-base.bin', bytes: 147951465 },
  // Plan 5 T3（I1）：MeloTTS 中英双语语音包（tar.bz2 归档，解包到 tts-zh/；
  // 激活判定 = 目录含 *.onnx + tokens.txt，与 sherpa TTS provider 口径一致）
  {
    id: 'tts-melo',
    kind: 'tts',
    fileName: 'model.onnx',
    bytes: 167006755,
    dirName: 'tts-zh'
  },
  {
    id: 'sensevoice',
    kind: 'asr',
    fileName: 'model.int8.onnx',
    bytes: 1047870769,
    dirName: 'sensevoice'
  },
  {
    id: 'paraformer-zh',
    kind: 'asr',
    fileName: 'model.int8.onnx',
    bytes: 996591364,
    dirName: 'paraformer-zh',
    optional: true
  }
]

export function modelMetaOf(id: ModelId): ModelCatalogMeta | undefined {
  return MODEL_CATALOG_META.find((meta) => meta.id === id)
}

/** models:progress 广播载荷（主进程 → 所有窗口） */
export interface ModelProgressEvent {
  id: ModelId
  received: number
  /** 服务器未给 Content-Length 时为 null（UI 用 catalog meta 估算） */
  total: number | null
  /** true = 下载结束（成功，或失败时携带 error） */
  done?: boolean
  /** 仅 done 失败时出现 */
  error?: string
}

/** 人类可读体积（141 MB / 1.2 GB；UI 提示用） */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) {
    const mb = bytes / 1024 ** 2
    return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}
