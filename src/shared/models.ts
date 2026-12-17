/**
 * 模型资产契约（主进程 ModelManager 与渲染进程识别页共用）。
 * 下载/导入/移除属于设置页能力（后续计划只在识别页展示可用性提示）。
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
