import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import type { RecognitionOptions } from '@shared/recognition'
import type {
  ProviderInput,
  RecognitionProvider,
  RecognizeContext,
  SupportCheck
} from '@shared/providers'
import type { TranscriptDoc, TranscriptSegment } from '@shared/transcript'
import { interpolateWords } from '@shared/transcript/interpolate'
import { parseJson } from '@shared/transcript/parse-json'
import { parseSrt } from '@shared/transcript/parse-srt'
import { parseVtt } from '@shared/transcript/parse-vtt'

/**
 * 纯文本 provider（Plan 3 T5）：本地已存在的文本/字幕文件直接成为转写正文。
 *
 * 解析规则：
 * - `.json` → shared `parseJson`（严格校验 version 1 形状）；
 * - `.srt` / `.vtt` → 对应 parser + `interpolateWords`（词级时间由段起止插值）；
 * - `.txt` / `.md` → 逐行成段，start=end=0、words=[]（Ruling Q4：直入提词需先 TTS，
 *   时长 0 的段由提词器以 0 时长处理并提示用户）；
 * - 其它后缀 → 抛错（由服务层转成 error 事件）。
 *
 * 识别语言与词级时间选项对本 provider 无效（识别语言取文档自带或用户选项）。
 */

const PLAIN_LINE_EXTENSIONS = new Set(['.txt', '.md'])

/** 逐行成段：trim 后跳过空行，零时长、无词 */
export function linesToSegments(text: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length > 0) segments.push({ text: trimmed, start: 0, end: 0, words: [] })
  }
  return segments
}

export function createTextProvider(): RecognitionProvider {
  return {
    id: 'text',
    label: 'Text import',
    supports(options: RecognitionOptions): SupportCheck {
      if (options.engine !== 'text') {
        return { ok: false, reason: `text provider cannot run engine '${options.engine}'` }
      }
      return { ok: true }
    },
    async recognize(input: ProviderInput, ctx: RecognizeContext): Promise<TranscriptDoc> {
      if (input.kind !== 'text') {
        throw new Error(`text provider only supports text input (got '${input.kind}')`)
      }
      if (ctx.signal.aborted) throw new Error('canceled')
      const ext = extname(input.path).toLowerCase()
      const raw = await readFile(input.path, 'utf8')
      if (ctx.signal.aborted) throw new Error('canceled')
      ctx.onProgress(0.5)

      let doc: TranscriptDoc
      if (ext === '.json') {
        doc = parseJson(raw)
      } else if (ext === '.srt') {
        doc = interpolateWords(parseSrt(raw))
      } else if (ext === '.vtt') {
        doc = interpolateWords(parseVtt(raw))
      } else if (PLAIN_LINE_EXTENSIONS.has(ext)) {
        doc = { version: 1, segments: linesToSegments(raw) }
      } else {
        throw new Error(`unsupported text format: ${ext.length > 0 ? ext : '(none)'}`)
      }
      ctx.onProgress(1)
      return doc
    }
  }
}
