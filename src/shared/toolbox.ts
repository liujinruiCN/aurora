/**
 * 媒体工具箱共享类型（Plan 5 T1）：
 * 主进程 toolbox 服务、IPC 校验与渲染进程页面共用同一口径。
 */

/** 四种操作：格式转换 / 提取音轨 / 裁剪 / 响度标准化 */
export const TOOLBOX_TASKS = ['convert', 'extract', 'trim', 'loudnorm'] as const
export type ToolboxTask = (typeof TOOLBOX_TASKS)[number]

/** 转换/提取的目标格式（音频焦点，mp4 视频转码不在本任务范围） */
export const TOOLBOX_FORMATS = ['mp3', 'm4a', 'wav', 'flac', 'ogg'] as const
export type ToolboxFormat = (typeof TOOLBOX_FORMATS)[number]

/** 裁剪上限：24 小时（数值边界兜底） */
export const MAX_TRIM_SEC = 86400

/** 允许作为输入的音视频后缀（与识别页媒体集合一致） */
export const TOOLBOX_SOURCE_EXTENSIONS = [
  'mp3',
  'wav',
  'flac',
  'ogg',
  'opus',
  'm4a',
  'aac',
  'ape',
  'wma',
  'mp4',
  'webm',
  'mov',
  'mkv',
  'avi'
] as const

export interface ToolboxOptions {
  /** convert / extract 的目标格式 */
  targetFormat?: ToolboxFormat
  /** trim 的区间（秒）：0 ≤ startSec < endSec ≤ 86400 */
  startSec?: number
  endSec?: number
}

export interface ToolboxRunInput {
  task: ToolboxTask
  path: string
  options: ToolboxOptions
}

/** toolbox:run 立即返回 taskId，进度/结果经 toolbox:progress 广播 */
export interface ToolboxRunResult {
  taskId: string
}

/**
 * 进度广播载荷：progress 0..1；
 * done:true 时附 outputPath（成功）或 error（失败）。
 */
export interface ToolboxProgressEvent {
  taskId: string
  progress: number
  done?: boolean
  error?: string
  outputPath?: string
}
