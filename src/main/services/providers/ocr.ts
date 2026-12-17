import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { RecognitionOptions } from '@shared/recognition'
import type {
  ProviderInput,
  RecognitionProvider,
  RecognizeContext,
  SupportCheck
} from '@shared/providers'
import type { TranscriptDoc, TranscriptSegment } from '@shared/transcript'

/**
 * OCR provider（Plan 3 T5）：tesseract.js 本地离线识别。
 *
 * 语言包（tessdata_fast 的 eng/chi_sim.traineddata）由
 * `scripts/fetch-models.mjs ocr-lang-eng|ocr-lang-chi_sim` 下载到 `<modelsDir>/tessdata/`；
 * worker 以 `langPath` 指向该目录、`gzip:false`、`cacheMethod:'none'` 创建——
 * 只读本地文件，不访问网络。两个语言包缺任一则 supports() 拒绝并给出原因。
 *
 * 结果映射：`recognize()` 的 `data.blocks[].paragraphs[].text`（或回退 `data.text`）
 * 逐非空行成段，start=end=0、words=[]（图片没有可靠时间轴；提词/字幕由段级时长插值）。
 */

/** 需要的语言包（与 tessdata_fast 文件名一致） */
export const OCR_LANGUAGES = ['eng', 'chi_sim'] as const

/** 缺失的语言包文件名列表（tessdataDir 不存在时视为全部缺失） */
export function missingOcrLanguages(tessdataDir: string): string[] {
  return OCR_LANGUAGES.map((lang) => `${lang}.traineddata`).filter(
    (file) => !existsSync(join(tessdataDir, file))
  )
}

/** tesseract worker 的最小结构（便于测试注入） */
export interface OcrWorkerLike {
  recognize(
    image: string,
    options?: Record<string, unknown>,
    output?: Record<string, unknown>
  ): Promise<{ data: OcrPageLike }>
  terminate?(): Promise<unknown>
}

/** recognize() 结果页中本 provider 消费的字段（其余忽略） */
export interface OcrPageLike {
  text?: unknown
  blocks?: unknown
}

export interface OcrProviderDeps {
  /** tessdata 语言包目录（<modelsDir>/tessdata） */
  tessdataDir: string
  /** 测试注入；默认懒加载 tesseract.js（首次 recognize 时创建并复用） */
  createWorker?: (tessdataDir: string) => Promise<OcrWorkerLike>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 多行文本 → 去空行、trim 后的行数组 */
function textLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

/**
 * 结果页 → 段落：优先 blocks[].paragraphs[].text 的逐行拆分；
 * 无 blocks（或段落无文本）回退整页 data.text 逐行。
 */
export function segmentsFromOcrPage(page: OcrPageLike): TranscriptSegment[] {
  const lines: string[] = []
  if (Array.isArray(page.blocks)) {
    for (const block of page.blocks) {
      if (!isRecord(block) || !Array.isArray(block['paragraphs'])) continue
      for (const paragraph of block['paragraphs']) {
        if (isRecord(paragraph) && typeof paragraph['text'] === 'string') {
          lines.push(...textLines(paragraph['text']))
        }
      }
    }
  }
  if (lines.length === 0 && typeof page.text === 'string') {
    lines.push(...textLines(page.text))
  }
  return lines.map((text) => ({ text, start: 0, end: 0, words: [] }))
}

/**
 * 默认 worker 工厂：动态 import tesseract.js（主进程构建默认将其外部化，
 * 运行时从 node_modules 加载），全部资源指向本地 tessdata 目录。
 */
async function createDefaultWorker(tessdataDir: string): Promise<OcrWorkerLike> {
  const mod = (await import('tesseract.js')) as unknown as {
    createWorker: (
      langs: string,
      oem: number,
      options: Record<string, unknown>
    ) => Promise<OcrWorkerLike>
  }
  // oem=1（LSTM_ONLY）与 tessdata_fast 语言包匹配
  return mod.createWorker(OCR_LANGUAGES.join('+'), 1, {
    langPath: tessdataDir,
    gzip: false,
    cacheMethod: 'none',
    logger: () => undefined
  })
}

export function createOcrProvider(deps: OcrProviderDeps): RecognitionProvider {
  const createWorker = deps.createWorker ?? createDefaultWorker
  let workerPromise: Promise<OcrWorkerLike> | null = null

  function ensureWorker(): Promise<OcrWorkerLike> {
    if (workerPromise === null) {
      workerPromise = createWorker(deps.tessdataDir).then(
        (worker) => worker,
        (err: unknown) => {
          workerPromise = null
          throw new Error(
            `OCR worker failed to start: ${err instanceof Error ? err.message : String(err)}`
          )
        }
      )
    }
    return workerPromise
  }

  return {
    id: 'ocr',
    label: 'OCR (Tesseract)',
    supports(options: RecognitionOptions): SupportCheck {
      if (options.engine !== 'ocr') {
        return { ok: false, reason: `ocr provider cannot run engine '${options.engine}'` }
      }
      const missing = missingOcrLanguages(deps.tessdataDir)
      if (missing.length > 0) {
        return { ok: false, reason: `OCR language data missing: ${missing.join(', ')}` }
      }
      return { ok: true }
    },
    async recognize(input: ProviderInput, ctx: RecognizeContext): Promise<TranscriptDoc> {
      if (input.kind !== 'image') {
        throw new Error(`ocr provider only supports image input (got '${input.kind}')`)
      }
      if (ctx.signal.aborted) throw new Error('canceled')
      ctx.onProgress(0.05)
      const worker = await ensureWorker()
      if (ctx.signal.aborted) throw new Error('canceled')
      ctx.onProgress(0.2)
      const { data } = await worker.recognize(input.path, {}, { blocks: true })
      if (ctx.signal.aborted) throw new Error('canceled')
      ctx.onProgress(1)
      return { version: 1, segments: segmentsFromOcrPage(data) }
    }
  }
}
