import type { TranscriptDoc } from '../transcript'
import { parseCueBlocks, splitBlocks } from './cues'

/** 需要跳过的 WebVTT 块：文件头、注释与样式/区域定义 */
const SKIPPED_BLOCK_HEAD = /^(WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/

/**
 * 解析 WebVTT：容忍 `WEBVTT` 头、`MM:SS.mmm` 与 `HH:MM:SS.mmm`、cue 内多行文本，
 * 跳过 NOTE/STYLE/REGION 块。时间行尾的 cue settings 会被忽略。
 */
export function parseVtt(input: string): TranscriptDoc {
  const blocks = splitBlocks(input).filter((block) => {
    const head = block.trim().split('\n')[0] ?? ''
    return head.length > 0 && !SKIPPED_BLOCK_HEAD.test(head)
  })
  return { version: 1, segments: parseCueBlocks(blocks.join('\n\n')) }
}
