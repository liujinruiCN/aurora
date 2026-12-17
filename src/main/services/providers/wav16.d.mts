/**
 * `wav16.mjs` 的类型声明（Plan 5 T5）。
 *
 * 解析器以 `.mjs` 共享给 sherpa ASR worker（原样 emit 的独立脚本，不能加载 .ts）
 * 与单测；本声明让 TypeScript 主路径/测试侧获得完整类型。
 */

/** wav 解析错误前缀（便于测试与日志定位） */
export declare const WAV_FORMAT_ERROR: string

/** 解析后的 16-bit PCM 单声道 wav */
export interface ParsedWav {
  sampleRate: number
  samples: Float32Array
  /** 时长（秒）= samples.length / sampleRate */
  durationSeconds: number
}

/**
 * 解析 RIFF/WAVE（只支持 PCM 16-bit 单声道）。
 * fmt/data 缺失或格式不符时抛带 `sherpa asr wav` 前缀的明确错误。
 */
export declare function parseWav16Mono(buf: Buffer): ParsedWav
