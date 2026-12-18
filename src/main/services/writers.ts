import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { OutputFormat } from '@shared/recognition'
import type { TranscriptDoc } from '@shared/transcript'
import { toJson, toSrt, toVtt } from '@shared/transcript/writer'

/**
 * 识别输出写入器（Plan 3 T4）：把同一份 TranscriptDoc 按所选格式落盘。
 * srt/vtt/json 复用 `src/shared/transcript/writer.ts`，txt/md/csv 在此实现；
 * 所有格式均为确定性文本（同一 doc 重复写出内容一致）。
 */

/** 秒 → `HH:MM:SS` 整秒时钟（四舍五入；md 段头用） */
function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(hours)}:${pad(minutes)}:${pad(secs)}`
}

/** txt：每段一行，段间空行分隔 */
function toTxt(doc: TranscriptDoc): string {
  return doc.segments.length === 0 ? '' : `${doc.segments.map((segment) => segment.text).join('\n\n')}\n`
}

/** md：`**#序号 [起–止]**` 段头（起止为整秒时钟）后跟段文本，段间空行分隔 */
function toMd(doc: TranscriptDoc): string {
  if (doc.segments.length === 0) return ''
  const blocks = doc.segments.map(
    (segment, index) =>
      `**#${index + 1} [${formatClock(segment.start)}–${formatClock(segment.end)}]**\n${segment.text}`
  )
  return `${blocks.join('\n\n')}\n`
}

/** CSV 表头：秒为十进制小数，文本第三列；speaker 为 Plan 6 T4 追加列（无标记留空） */
const CSV_HEADER = 'segment_start_sec,segment_end_sec,text,speaker'

/** 按 RFC 4180 转义字段：含逗号/双引号/换行时整体加双引号，内部双引号翻倍 */
function csvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** csv：表头 + 每段 `start,end,text,speaker`（秒原样十进制；speaker 列 additive，缺省空） */
function toCsv(doc: TranscriptDoc): string {
  const rows = doc.segments.map(
    (segment) =>
      `${String(segment.start)},${String(segment.end)},${csvField(segment.text)},${segment.speaker === undefined ? '' : String(segment.speaker)}`
  )
  return `${[CSV_HEADER, ...rows].join('\n')}\n`
}

/** 单格式渲染器（json 用 shared 的 toJson，保持 version 1 校验形状） */
const RENDERERS: Record<OutputFormat, (doc: TranscriptDoc) => string> = {
  txt: toTxt,
  md: toMd,
  csv: toCsv,
  srt: toSrt,
  vtt: toVtt,
  json: toJson
}

/**
 * 把 doc 按 formats 写到 `dir/<baseName>.<fmt>`（目录递归创建）。
 * 返回按请求顺序排列的绝对路径；formats 为空时返回空数组。
 */
export async function writeOutputs(
  dir: string,
  baseName: string,
  doc: TranscriptDoc,
  formats: OutputFormat[]
): Promise<string[]> {
  await mkdir(dir, { recursive: true })
  const paths: string[] = []
  for (const format of formats) {
    const file = resolve(dir, `${baseName}.${format}`)
    await writeFile(file, RENDERERS[format](doc), 'utf8')
    paths.push(file)
  }
  return paths
}
