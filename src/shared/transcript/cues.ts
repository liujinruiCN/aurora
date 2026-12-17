import type { TranscriptSegment } from '../transcript'

/** 统一换行并去除 BOM，SRT/VTT 共用 */
export function normalizeTranscriptText(input: string): string {
  return input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

/** 以空行切分 cue 块 */
export function splitBlocks(input: string): string[] {
  return normalizeTranscriptText(input).split(/\n[ \t]*\n/)
}

/**
 * 解析时间戳，支持 `HH:MM:SS,mmm`、`HH:MM:SS.mmm`、`MM:SS.mmm`（毫秒小数点为逗号或点）。
 * 无法解析返回 null。
 */
export function parseTimestamp(raw: string): number | null {
  const match = /^(?:(\d+):)?(\d{1,3}):(\d{1,3})[,.](\d{1,3})$/.exec(raw.trim())
  if (!match) return null
  const hours = Number(match[1] ?? '0')
  const minutes = Number(match[2] ?? '')
  const seconds = Number(match[3] ?? '')
  const fraction = Number(`0.${match[4] ?? ''}`)
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds) || !Number.isFinite(fraction)) {
    return null
  }
  return hours * 3600 + minutes * 60 + seconds + fraction
}

/** 解析 `start --> end [cue settings]` 时间行，失败返回 null */
function parseTimeLine(line: string): { start: number; end: number } | null {
  const arrow = line.indexOf('-->')
  if (arrow === -1) return null
  const startRaw = line.slice(0, arrow).trim()
  const endRaw = line.slice(arrow + 3).trim().split(/\s+/)[0] ?? ''
  const start = parseTimestamp(startRaw)
  const end = parseTimestamp(endRaw)
  if (start === null || end === null) return null
  return { start, end }
}

/**
 * SRT/VTT 共用的 cue 解析器。
 * 忽略时间行之前的行（含 SRT 纯数字序号行与 VTT cue id），时间行之后的行拼接为文本。
 */
export function parseCueBlocks(input: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = []
  for (const block of splitBlocks(input)) {
    const trimmed = block.trim()
    if (trimmed.length === 0) continue
    const lines = trimmed.split('\n')
    const timeIndex = lines.findIndex((line) => line.includes('-->'))
    if (timeIndex === -1) continue
    const time = parseTimeLine(lines[timeIndex]!)
    if (time === null) continue
    const text = lines.slice(timeIndex + 1).join('\n')
    segments.push({ text, start: time.start, end: time.end, words: [] })
  }
  return segments
}
