import type { TranscriptDoc } from '../transcript'
import { parseCueBlocks } from './cues'

/**
 * 解析 SRT：忽略 cue 序号行，支持多行文本与 CRLF。
 * 每个 segment 的 words 为空数组，可再用 interpolateWords 生成伪词。
 */
export function parseSrt(input: string): TranscriptDoc {
  return { version: 1, segments: parseCueBlocks(input) }
}

export { parseVtt } from './parse-vtt'
