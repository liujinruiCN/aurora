/**
 * `sherpa-asr-worker.mjs` 的测试可 import 声明（Plan 5 T5）。
 *
 * worker 本体只在 worker_threads 内接线（parentPort 非 null 时）；单测 import
 * 本文件仅为断言识别器配置形状（`buildSherpaAsrConfig`），不加载原生模块。
 */

/** worker 失败错误前缀（加载/初始化失败） */
export declare const SHERPA_WORKER_FAILED: string

/** worker 侧解析后的主模型文件 */
export interface SherpaAsrWorkerModelFiles {
  /** 模型目录（绝对路径） */
  dir: string
  /** 主模型 *.onnx（int8 优先，其次 fp32，最后首个 *.onnx） */
  model: string
  /** tokens.txt */
  tokens: string
}

/** 构造 OfflineRecognizer config（sherpa-onnx-node 口径；与 worker 内实现一致） */
export declare function buildSherpaAsrConfig(opts: {
  engineId: 'sensevoice' | 'paraformer-zh'
  model: SherpaAsrWorkerModelFiles
  /** 请求语言；sensevoice 不支持时收敛 auto（paraformer 忽略） */
  language: string
  sampleRate?: number
}): Record<string, unknown>

/** diarization 默认聚类阈值（worker 与客户端同值） */
export declare const DIARIZATION_DEFAULT_THRESHOLD: number

/**
 * 构造 OfflineSpeakerDiarization config（Plan 6 T4；字段名以
 * sherpa-onnx-node/types.js 为准：segmentation.pyannote.model / embedding.model /
 * clustering.{numClusters, threshold}）。
 */
export declare function buildDiarizationConfig(opts: {
  segmentationModel: string
  embeddingModel: string
  threshold?: number
}): Record<string, unknown>
