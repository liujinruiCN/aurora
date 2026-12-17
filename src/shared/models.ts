/**
 * 模型资产契约（主进程 ModelManager 与渲染进程识别页/设置页共用）。
 * 下载/导入/移除属于设置页能力（识别页只展示可用性提示）。
 */

/** 可管理模型 id（MODEL_CATALOG 键） */
export type ModelId = 'whisper-base' | 'vits-zh' | 'vits-en'

/** 模型用途分类 */
export type ModelKind = 'whisper' | 'tts'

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
  fileName: string
  /** catalog 预期体积（字节）；缺失文件时 UI 用它展示「期望大小」 */
  bytes: number
}

export const MODEL_CATALOG_META: readonly ModelCatalogMeta[] = [
  { id: 'whisper-base', kind: 'whisper', fileName: 'ggml-base.bin', bytes: 147951465 },
  { id: 'vits-zh', kind: 'tts', fileName: 'vits-zh-hf-fanchen-C.onnx', bytes: 121266652 },
  { id: 'vits-en', kind: 'tts', fileName: 'en_US-lessac-medium.onnx', bytes: 63201425 }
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
