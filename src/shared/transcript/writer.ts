import type { TranscriptDoc } from '../transcript'

/** 秒 → `HH:MM:SS,mmm`（SRT）或 `HH:MM:SS.mmm`（VTT） */
function formatTimestamp(seconds: number, decimalMark: ',' | '.'): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000))
  const hours = Math.floor(totalMs / 3_600_000)
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000)
  const secs = Math.floor((totalMs % 60_000) / 1000)
  const ms = totalMs % 1000
  const pad = (value: number, width: number): string => String(value).padStart(width, '0')
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(secs, 2)}${decimalMark}${pad(ms, 3)}`
}

/** 段文本前缀：speaker 存在时加 `[说话人 N] `（Plan 6 T4；SRT/VTT 共用） */
function prefixedText(segment: { text: string; speaker?: number }): string {
  return segment.speaker === undefined ? segment.text : `[说话人 ${segment.speaker}] ${segment.text}`
}

function formatCues(doc: TranscriptDoc, decimalMark: ',' | '.', withIndex: boolean): string[] {
  return doc.segments.map((segment, index) => {
    const timing = `${formatTimestamp(segment.start, decimalMark)} --> ${formatTimestamp(segment.end, decimalMark)}`
    const head = withIndex ? `${index + 1}\n${timing}` : timing
    return `${head}\n${prefixedText(segment)}`
  })
}

/** 写出 SRT：cue 序号从 1 起，每 cue 文本 = segment.text，空行分隔 */
export function toSrt(doc: TranscriptDoc): string {
  const cues = formatCues(doc, ',', true)
  return cues.length === 0 ? '' : `${cues.join('\n\n')}\n`
}

/** 写出 WebVTT：带 WEBVTT 头，毫秒小数点为点 */
export function toVtt(doc: TranscriptDoc): string {
  const cues = formatCues(doc, '.', false)
  return cues.length === 0 ? 'WEBVTT\n' : `WEBVTT\n\n${cues.join('\n\n')}\n`
}

/** 写出 version 1 JSON 文档（2 空格缩进，便于人工检查） */
export function toJson(doc: TranscriptDoc): string {
  return `${JSON.stringify(doc, null, 2)}\n`
}
