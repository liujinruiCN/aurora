import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { RecognitionOptions } from '@shared/recognition'
import type {
  ProviderInput,
  RecognitionProvider,
  RecognizeContext,
  SupportCheck
} from '@shared/providers'
import type { TranscriptDoc, TranscriptSegment, TranscriptWord } from '@shared/transcript'

/**
 * whisper-cli v1.9.1 `-ojf` JSON 的 `offsets` 单位为**毫秒**（实测基准：
 * 2s 正弦音频 → `offsets.to = 2000`，同时 `timestamps.to = "00:00:02,000"`；
 * whisper.cpp 内部 tick 为厘秒，JSON 输出时已 ×10 记为毫秒）。
 * 因此秒化一律 `offsets / 1000`（整数除法精确）。`timestamps` 字符串仅为回退来源。
 */
const OFFSETS_PER_SECOND = 1000

const STDERR_TAIL_LIMIT = 4000

/** whisper.cpp v1.9.1 实际进度行：`whisper_print_progress_callback: progress = 100%` */
const PROGRESS_LINE = /progress\s*[=:]\s*(\d+)%/i

/** 特殊 token（`[_BEG_]`、`[_TT_200]` 等）不参与词文本合并 */
const SPECIAL_TOKEN = /^\[_.*\]$/

export interface WhisperRunResult {
  code: number
  stderrTail: string
}

export interface WhisperRunOptions {
  signal: AbortSignal
  /** 默认 runner 从 stderr 进度行解析后回调；注入的 run 可忽略 */
  onProgress?: (progress: number) => void
}

export type WhisperRun = (
  args: string[],
  opts: WhisperRunOptions
) => Promise<WhisperRunResult>

export interface WhisperProviderDeps {
  /** whisper-cli.exe 绝对路径（bins.ts 的 whisperBinPath） */
  binPath: string
  /** ggml-*.bin 模型绝对路径 */
  modelPath: string
  /** 输出 JSON 的临时目录（服务层创建/清理该目录） */
  tmpDir: string
  /** 测试注入；默认 spawn 真实子进程 */
  run?: WhisperRun
}

/**
 * recognize 可选第三参数（RecognitionProvider 契约只给 input/ctx，
 * 语言与词级开关由服务层在调用点注入；缺省 `auto` + 保留词级时间）。
 */
export interface WhisperRecognizeOptions {
  language?: string
  timestamps?: boolean
}

/** 比 RecognitionProvider 多一个可选 options 参数；仍可直接赋给 RecognitionProvider */
export interface WhisperRecognitionProvider extends RecognitionProvider {
  recognize(
    input: ProviderInput,
    ctx: RecognizeContext,
    options?: WhisperRecognizeOptions
  ): Promise<TranscriptDoc>
}

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** offsets 毫秒 → 秒；缺失/非法返回 null */
function offsetsSeconds(offsets: unknown, key: 'from' | 'to'): number | null {
  if (!isRecord(offsets)) return null
  const value = finiteNumber(offsets[key])
  return value === null ? null : value / OFFSETS_PER_SECOND
}

/** 回退：解析 `HH:MM:SS,mmm` 字符串 */
function timestampSeconds(raw: unknown): number | null {
  if (typeof raw !== 'string') return null
  const match = /^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(raw.trim())
  if (!match) return null
  const fraction = Number((match[4] ?? '').padEnd(3, '0'))
  return (
    Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + fraction / 1000
  )
}

/** 段边界：offsets（权威来源）优先，timestamps 字符串兜底，最终 0 */
function boundarySeconds(entry: Json, key: 'from' | 'to'): number {
  const fromOffsets = offsetsSeconds(entry.offsets, key)
  if (fromOffsets !== null) return fromOffsets
  const fromTimestamps = isRecord(entry.timestamps)
    ? timestampSeconds(entry.timestamps[key])
    : null
  return fromTimestamps ?? 0
}

/** CJK 判定与 interpolate.ts 口径一致（含假名、Hangul、CJK 标点、全角形式） */
function isCjkChar(char: string | undefined): boolean {
  if (char === undefined) return false
  const cp = char.codePointAt(0) ?? 0
  return (
    (cp >= 0x2e80 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef)
  )
}

function firstChar(text: string): string | undefined {
  return [...text][0]
}

function lastChar(text: string): string | undefined {
  const chars = [...text]
  return chars[chars.length - 1]
}

interface WordAccumulator {
  text: string
  start: number
  end: number
  conf: number | null
}

/**
 * token 序列 → 词：
 * - 新词起点：首个 token、token 以空白开头（`-ml 1 -sow` 的词边界）、
 *   前词以 CJK 结尾（无空格语言逐字断词）、或新 token 以 CJK 开头且前词非 CJK；
 * - 词时间 = 首 token offsets.from / 末 token offsets.to；conf = 各 token p 的最小值；
 * - 空白/特殊 token（`[_BEG_]` 等）跳过。
 */
function mergeTokens(rawTokens: unknown): TranscriptWord[] {
  if (!Array.isArray(rawTokens)) return []
  const words: TranscriptWord[] = []
  let current: WordAccumulator | null = null
  const flush = (): void => {
    if (current === null) return
    const text = current.text.trim()
    if (text.length > 0) {
      words.push(
        current.conf === null
          ? { text, start: current.start, end: current.end }
          : { text, start: current.start, end: current.end, conf: current.conf }
      )
    }
    current = null
  }
  for (const raw of rawTokens) {
    if (!isRecord(raw)) continue
    const tokenText = typeof raw.text === 'string' ? raw.text : ''
    const trimmed = tokenText.trim()
    if (trimmed.length === 0 || SPECIAL_TOKEN.test(trimmed)) continue
    const tokenStart = offsetsSeconds(raw.offsets, 'from')
    const tokenEnd = offsetsSeconds(raw.offsets, 'to') ?? tokenStart
    const p = finiteNumber(raw.p)
    const beginsWord =
      current === null ||
      /^\s/.test(tokenText) ||
      isCjkChar(lastChar(current.text)) ||
      (isCjkChar(firstChar(trimmed)) && !isCjkChar(lastChar(current.text)))
    if (beginsWord) flush()
    if (current === null) {
      current = { text: trimmed, start: tokenStart ?? 0, end: tokenEnd ?? 0, conf: p }
    } else {
      current.text += trimmed
      if (tokenEnd !== null) current.end = tokenEnd
      if (p !== null && (current.conf === null || p < current.conf)) current.conf = p
    }
  }
  flush()
  return words
}

/**
 * 解析 whisper-cli `-ojf` 全量 JSON（唯一支持的形状：
 * `{ result: { language }, transcription: [{ text, timestamps, offsets, tokens[] }] }`）。
 * - 段 start/end 取 `offsets` ÷ 1000（毫秒转秒；`timestamps` 字符串仅回退）；
 * - `opts.timestamps === false` → 所有 `words` 置空（段保留，提词器仍可用）；
 * - 空文本段（`-ml 1` 下的 `[_BEG_]` 产生的空段）跳过；
 * - 缺 tokens 的段保留、words 为空（交由 interpolate 兜底）。
 */
export function parseWhisperJson(jsonText: string, opts: { timestamps: boolean }): TranscriptDoc {
  let raw: unknown
  try {
    raw = JSON.parse(jsonText)
  } catch {
    throw new Error('invalid whisper json')
  }
  if (!isRecord(raw) || !Array.isArray(raw.transcription)) {
    throw new Error('invalid whisper json')
  }
  const segments: TranscriptSegment[] = []
  for (const entry of raw.transcription) {
    if (!isRecord(entry)) continue
    const text = typeof entry.text === 'string' ? entry.text.trim() : ''
    if (text.length === 0) continue
    segments.push({
      text,
      start: boundarySeconds(entry, 'from'),
      end: boundarySeconds(entry, 'to'),
      words: opts.timestamps ? mergeTokens(entry.tokens) : []
    })
  }
  const result = isRecord(raw.result) ? raw.result : null
  const language =
    result !== null && typeof result.language === 'string' && result.language.length > 0
      ? result.language
      : undefined
  return language === undefined ? { version: 1, segments } : { version: 1, language, segments }
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/** 默认 runner：spawn 子进程，聚合 stdout/stderr 尾部，逐行解析进度，abort 时 kill */
function createProcessRunner(binPath: string): WhisperRun {
  return (args, { signal, onProgress }) =>
    new Promise<WhisperRunResult>((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error('canceled'))
        return
      }
      const child = spawn(binPath, args, { windowsHide: true })
      let tail = ''
      let pending = ''
      let settled = false
      const settle = (fn: () => void): void => {
        if (settled) return
        settled = true
        fn()
      }
      const report = (line: string): void => {
        const match = PROGRESS_LINE.exec(line)
        if (match && onProgress) onProgress(clampProgress(Number(match[1]) / 100))
      }
      const consume = (chunk: Buffer | string): void => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
        tail = (tail + text).slice(-STDERR_TAIL_LIMIT)
        pending += text
        const lines = pending.split(/\r?\n/)
        pending = lines.pop() ?? ''
        for (const line of lines) report(line)
      }
      const onAbort = (): void => {
        child.kill()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      const detach = (): void => signal.removeEventListener('abort', onAbort)
      child.stdout.on('data', consume)
      child.stderr.on('data', consume)
      child.on('error', (err) => {
        detach()
        settle(() => reject(err))
      })
      child.on('close', (code) => {
        detach()
        if (pending.length > 0) report(pending)
        if (signal.aborted) {
          settle(() => reject(new Error('canceled')))
          return
        }
        settle(() => resolve({ code: code ?? -1, stderrTail: tail }))
      })
    })
}

/**
 * whisper-cli 识别 provider。
 *
 * 契约：recognize 收到的 input 已是服务层预处理后的 **16kHz 单声道 wav**
 * （RecognitionService 负责 ffmpeg 抽取），本 provider 不再转码。
 * 调用点可通过可选第三参数传入 language/timestamps；缺省 `auto` 且保留词级时间。
 */
export function createWhisperProvider(deps: WhisperProviderDeps): WhisperRecognitionProvider {
  const run = deps.run ?? createProcessRunner(deps.binPath)

  return {
    id: 'whisper-base',
    label: 'Whisper Base',
    supports(options: RecognitionOptions): SupportCheck {
      if (!options.engine.startsWith('whisper')) {
        return { ok: false, reason: `whisper-cli provider cannot run engine '${options.engine}'` }
      }
      return { ok: true }
    },
    async recognize(
      input: ProviderInput,
      ctx: RecognizeContext,
      options?: WhisperRecognizeOptions
    ): Promise<TranscriptDoc> {
      if (input.kind !== 'media') {
        throw new Error(`whisper-cli provider only supports media input (got '${input.kind}')`)
      }
      await mkdir(deps.tmpDir, { recursive: true })
      const outBase = join(deps.tmpDir, `whisper-${randomUUID()}`)
      const jsonPath = `${outBase}.json`
      const language =
        options?.language !== undefined && options.language.length > 0 ? options.language : 'auto'
      const args = [
        '-m',
        deps.modelPath,
        '-f',
        input.path,
        '-ojf',
        '-of',
        outBase,
        '-l',
        language,
        '-ml',
        '1',
        '-sow',
        '-pp',
        '-np'
      ]
      try {
        let result: WhisperRunResult
        try {
          result = await run(args, {
            signal: ctx.signal,
            onProgress: (progress) => ctx.onProgress(clampProgress(progress))
          })
        } catch (err) {
          if (ctx.signal.aborted) throw new Error('canceled')
          throw err instanceof Error ? err : new Error(String(err))
        }
        if (ctx.signal.aborted) throw new Error('canceled')
        if (result.code !== 0) {
          throw new Error(
            `whisper-cli exited with code ${result.code}: ${result.stderrTail.trim()}`
          )
        }
        const jsonText = await readFile(jsonPath, 'utf8')
        return parseWhisperJson(jsonText, { timestamps: options?.timestamps ?? true })
      } finally {
        await rm(jsonPath, { force: true }).catch(() => undefined)
      }
    }
  }
}
