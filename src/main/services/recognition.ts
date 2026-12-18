import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { applyBasicPunctuation, markUncertain, normalizeDisplayText } from '@shared/normalize'
import type {
  DiarizationStatus,
  EngineId,
  EnginesPayload,
  EngineStatus,
  JobEvent,
  RecognitionBackend,
  RecognitionOptions
} from '@shared/recognition'
import { isSttEngine } from '@shared/recognition'
import type { ProviderInput, RecognitionProvider } from '@shared/providers'
import type { SourceType } from '@shared/library'
import type { TranscriptDoc } from '@shared/transcript'
import { assignSpeakers, type SpeakerTurn } from '@shared/transcript/speakers'
import { splitDocToWords } from '@shared/transcript/split-words'
import type { LibraryService } from './library'
import { writeOutputs } from './writers'

/**
 * 识别队列服务（Plan 3 T5）：单并发 FIFO，串联 预处理 → provider 识别 → 后处理 →
 * 输出写出 → 指纹入库（写出路径随记录持久化，Plan 6 T5），并向订阅者/注入的 emit 推送 JobEvent。
 *
 * 关键裁定：
 * - stt 预处理由本服务自行 spawn `ffmpeg -vn -ac 1 -ar 16000 -f wav`（不经过 MediaService），
 *   临时 wav 落在 `<tmpDir>/<jobId>.wav` 并在 finally 中清理；
 * - 后端按扩展名解析（audio/video→stt、图片→ocr、txt/md/json/srt/vtt→text），
 *   显式 backend 覆盖；engine 与输入类型不匹配 → `engine cannot handle this input`；
 * - 后处理顺序：punctuation → normalizeText → markUncertain(0.45) → wordSplit → 入库；
 * - mediaHash 为源文件的流式 sha256（不改动库服务）。
 */

/** 音频容器后缀（走 stt） */
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'ape', 'wma'])
/** 视频容器后缀（走 stt，sourceType 记为 video） */
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi'])
/** 图片后缀（走 ocr） */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tiff', 'tif'])
/** 文本后缀（走 text） */
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'json', 'srt', 'vtt'])

/** markUncertain 阈值（Ruling：0.45） */
const UNCERTAIN_THRESHOLD = 0.45

/** stt 预处理输出参数（whisper 需要 16kHz 单声道 wav） */
const WAV_SAMPLE_RATE = 16000

export interface RecognitionInput {
  path: string
  options: RecognitionOptions
}

/**
 * 说话人分离器端口（Plan 6 T4，Ruling U4）：由 main 注入
 * `createSherpaDiarizer` 实现；测试注入 fake。diarize 返回 turn（speaker 0 起），
 * 服务层经 assignSpeakers 映射为 1 起的 TranscriptSegment.speaker。
 */
export interface RecognitionDiarizer {
  availability(): DiarizationStatus
  diarize(wavPath: string, opts?: { signal?: AbortSignal }): Promise<SpeakerTurn[]>
}

export interface RecognitionServiceDeps {
  /** 引擎注册表：键为 EngineId，缺省/未注册的引擎报告不可用 */
  providers: Partial<Record<EngineId, RecognitionProvider>>
  library: LibraryService
  /** 输出目录（Ruling Q3：userData/aurora/exports） */
  exportsDir: string
  /** 预处理临时目录（<tmpDir>/<jobId>.wav，任务结束即删） */
  tmpDir: string
  /** ffmpeg.exe 绝对路径（resources/bin/ffmpeg.exe） */
  ffmpegBin: string
  /** 事件出口（main 进程接 webContents.send 广播到所有窗口） */
  emit?: (event: JobEvent) => void
  /** 测试注入：媒体哈希（默认流式 sha256） */
  hashFile?: (path: string) => Promise<string>
  /** 测试注入：jobId 生成（默认 randomUUID） */
  jobIdGen?: () => string
  /** 说话人分离（Plan 6 T4）：stt 成功后可选步骤；缺省 = 分离恒不可用 */
  diarizer?: RecognitionDiarizer
}

export interface RecognitionService {
  enqueue(input: RecognitionInput): Promise<{ jobId: string }>
  cancel(jobId: string): void
  subscribe(cb: (event: JobEvent) => void): () => void
  engines(): EnginesPayload
}

/** 排队中的任务（AbortController 供取消当前/未启动任务） */
interface QueueItem extends RecognitionInput {
  jobId: string
  controller: AbortController
}

function extensionOf(path: string): string {
  return extname(path).toLowerCase().replace(/^\./, '')
}

/**
 * 后端解析：显式 backend 优先；`auto` 按扩展名——
 * 音频/视频 → stt、图片 → ocr、文本 → text，其余返回 null（不支持）。
 */
export function resolveRecognitionBackend(
  path: string,
  backend: RecognitionBackend
): 'stt' | 'text' | 'ocr' | null {
  if (backend !== 'auto') return backend
  const ext = extensionOf(path)
  if (AUDIO_EXTENSIONS.has(ext) || VIDEO_EXTENSIONS.has(ext)) return 'stt'
  if (IMAGE_EXTENSIONS.has(ext)) return 'ocr'
  if (TEXT_EXTENSIONS.has(ext)) return 'text'
  return null
}

/** 源文件名去扩展名（输出与标题基线） */
function stripExtension(path: string): string {
  const name = basename(path)
  const ext = extname(name)
  return ext.length > 0 ? name.slice(0, -ext.length) : name
}

/** 流式 sha256（大媒体文件不整读内存） */
function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk: Buffer) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/** 文档时长（秒级段尾最大值 → 毫秒；text/ocr 为 0） */
function docDurationMs(doc: TranscriptDoc): number {
  let maxEnd = 0
  for (const segment of doc.segments) {
    if (segment.end > maxEnd) maxEnd = segment.end
  }
  return Math.round(maxEnd * 1000)
}

/**
 * postprocess：按选项顺序组合（punctuation → normalizeText → markUncertain → wordSplit）。
 * wordSplit（Plan 6 T3 / issue #8，Ruling U1）在**服务层**对 provider 结果做后置拆词：
 * 先让标点/规范化/不确定标记作用于自然句段，再把每个词拆成独立段（uncertain 等词字段保留）。
 */
function postProcess(doc: TranscriptDoc, options: RecognitionOptions): TranscriptDoc {
  let next = doc
  if (options.punctuation) next = applyBasicPunctuation(next)
  if (options.normalizeText) next = normalizeDisplayText(next)
  if (options.markUncertain) next = markUncertain(next, UNCERTAIN_THRESHOLD)
  if (options.wordSplit === true) next = splitDocToWords(next)
  return next
}

/**
 * ffmpeg 抽取 16k 单声道 wav。abort 时 kill 子进程并以 `canceled` 拒绝。
 * 参数用数组（禁 shell 字符串）。
 */
function extractWav(
  exe: string,
  input: string,
  output: string,
  signal: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('canceled'))
      return
    }
    const child = spawn(
      exe,
      [
        '-y',
        '-v',
        'error',
        '-i',
        input,
        '-vn',
        '-ac',
        '1',
        '-ar',
        String(WAV_SAMPLE_RATE),
        '-f',
        'wav',
        output
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
    )
    let stderr = ''
    let settled = false
    const settle = (fn: () => void): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void => {
      child.kill()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000)
    })
    child.on('error', (err) => {
      settle(() => reject(new Error(`ffmpeg failed to start: ${err.message}`)))
    })
    child.on('close', (code) => {
      if (signal.aborted) {
        settle(() => reject(new Error('canceled')))
        return
      }
      if (code === 0) {
        settle(() => resolve())
      } else {
        settle(() => reject(new Error(`ffmpeg failed (${String(code)}): ${stderr.trim()}`)))
      }
    })
  })
}

export function createRecognitionService(deps: RecognitionServiceDeps): RecognitionService {
  const hashFile = deps.hashFile ?? sha256File
  const jobIdGen = deps.jobIdGen ?? ((): string => randomUUID())
  const subscribers = new Set<(event: JobEvent) => void>()
  const queue: QueueItem[] = []
  let running: QueueItem | null = null

  function publish(event: JobEvent): void {
    for (const subscriber of subscribers) {
      try {
        subscriber(event)
      } catch {
        // 订阅者异常不阻断任务流水（也不重试）
      }
    }
    try {
      deps.emit?.(event)
    } catch {
      // 广播失败（窗口已销毁等）同样不阻断流水
    }
  }

  /** 引擎 + 输入类型匹配：返回 provider 与 provider 期望的输入 kind */
  function selectProvider(
    backend: 'stt' | 'text' | 'ocr',
    engine: EngineId
  ): { provider: RecognitionProvider; kind: ProviderInput['kind'] } {
    let providerId: EngineId
    let kind: ProviderInput['kind']
    if (backend === 'text') {
      if (engine !== 'text') throw new Error('engine cannot handle this input')
      providerId = 'text'
      kind = 'text'
    } else if (backend === 'ocr') {
      if (engine !== 'ocr') throw new Error('engine cannot handle this input')
      providerId = 'ocr'
      kind = 'image'
    } else {
      // STT：whisper 家族 + sherpa 质量引擎（T8）；provider 键与 EngineId 同名
      if (!isSttEngine(engine)) throw new Error('engine cannot handle this input')
      providerId = engine
      kind = 'media'
    }
    const provider = deps.providers[providerId]
    if (!provider) throw new Error(`engine not available: ${engine}`)
    return { provider, kind }
  }

  /** 记录来源类型：text→text、ocr→image、stt 按容器区分 audio/video */
  function sourceTypeOf(backend: 'stt' | 'text' | 'ocr', path: string): SourceType {
    if (backend === 'text') return 'text'
    if (backend === 'ocr') return 'image'
    return VIDEO_EXTENSIONS.has(extensionOf(path)) ? 'video' : 'audio'
  }

  function isCanceled(item: QueueItem): boolean {
    return item.controller.signal.aborted
  }

  /**
   * diarize + 段标注（Ruling U4：服务层统一，不侵入 provider）：
   * - 分离失败 → console.warn 后返回原 doc（任务继续，无 speaker）；
   * - 取消 → 抛 canceled（job 以取消收尾，不落库）；
   * - 无 turn（静音/短音频）→ 原样返回。
   */
  async function applyDiarization(
    item: QueueItem,
    doc: TranscriptDoc,
    wavPath: string
  ): Promise<TranscriptDoc> {
    const diarizer = deps.diarizer
    if (diarizer === undefined || doc.segments.length === 0) return doc
    try {
      const turns = await diarizer.diarize(wavPath, { signal: item.controller.signal })
      if (isCanceled(item)) throw new Error('canceled')
      return turns.length === 0 ? doc : assignSpeakers(doc, turns)
    } catch (err) {
      if (isCanceled(item) || (err instanceof Error && err.message === 'canceled')) {
        throw new Error('canceled')
      }
      console.warn(
        `[aurora] speaker diarization failed (${item.jobId}): ${err instanceof Error ? err.message : String(err)}`
      )
      return doc
    }
  }

  async function runJob(item: QueueItem): Promise<void> {
    running = item
    const { jobId, path, options } = item
    const signal = item.controller.signal
    let wavPath: string | null = null
    try {
      const backend = resolveRecognitionBackend(path, options.backend)
      if (backend === null) throw new Error('unsupported input type')
      const { provider, kind } = selectProvider(backend, options.engine)
      const support = provider.supports(options)
      if (!support.ok) throw new Error(support.reason)
      if (isCanceled(item)) throw new Error('canceled')

      let recognizePath = path
      if (backend === 'stt') {
        await mkdir(deps.tmpDir, { recursive: true })
        wavPath = join(deps.tmpDir, `${jobId}.wav`)
        publish({ jobId, phase: 'preprocess', progress: 0 })
        await extractWav(deps.ffmpegBin, path, wavPath, signal)
        if (isCanceled(item)) throw new Error('canceled')
        publish({ jobId, phase: 'preprocess', progress: 1 })
        recognizePath = wavPath
      }

      const doc = await provider.recognize(
        { kind, path: recognizePath },
        {
          onProgress: (progress) => publish({ jobId, phase: 'recognize', progress: clamp01(progress) }),
          signal
        },
        { language: options.language, timestamps: options.timestamps }
      )
      if (isCanceled(item)) throw new Error('canceled')

      // 说话人分离（Plan 6 T4，Ruling U4）：stt 成功后、后处理前，对预处理 16k wav
      // 做一次 diarization 并标注 speaker。失败不阻断任务（warn + 无 speaker 继续）；
      // 取消仍按取消处理（diarize 无法中途打断，返回后补检查）。
      const separated =
        backend === 'stt' &&
        options.diarize === true &&
        wavPath !== null &&
        deps.diarizer !== undefined &&
        deps.diarizer.availability().available
          ? await applyDiarization(item, doc, wavPath)
          : doc

      publish({ jobId, phase: 'post', progress: 0 })
      const processed = postProcess(separated, options)
      publish({ jobId, phase: 'post', progress: 1 })

      publish({ jobId, phase: 'write', progress: 0 })
      const mediaHash = await hashFile(path)
      // 写阶段取消守卫：哈希不可中断，完成后再入库会导致已取消任务落库/写出
      if (isCanceled(item)) throw new Error('canceled')
      // Plan 6 T5：先写导出文件，再把写出路径随入库持久化（删除记录时可连带清理）
      const outputs = await writeOutputs(
        deps.exportsDir,
        stripExtension(path),
        processed,
        options.outputs
      )
      if (isCanceled(item)) throw new Error('canceled')
      const registered = await deps.library.registerResult({
        sourcePath: path,
        sourceType: sourceTypeOf(backend, path),
        mediaHash,
        doc: processed,
        engine: options.engine,
        language:
          options.language.length > 0 ? options.language : (processed.language ?? 'auto'),
        durationMs: docDurationMs(processed),
        titleHint: stripExtension(path),
        outputs
      })
      publish({ jobId, phase: 'write', progress: 1 })

      publish({
        jobId,
        phase: 'done',
        progress: 1,
        record: registered.record,
        material: registered.material,
        isNewMaterial: registered.isNewMaterial,
        outputs,
        // T8：结果面板需要正文（渲染段落 / 段落编辑 / 送入提词器），随 done 一并广播
        doc: processed
      })
    } catch (err) {
      const canceled = isCanceled(item) || (err instanceof Error && err.message === 'canceled')
      const message = canceled ? 'canceled' : err instanceof Error ? err.message : String(err)
      publish({ jobId, phase: 'error', progress: 0, error: message })
    } finally {
      if (wavPath !== null) {
        await rm(wavPath, { force: true }).catch(() => undefined)
      }
      running = null
      pump()
    }
  }

  function pump(): void {
    if (running !== null) return
    const next = queue.shift()
    if (!next) return
    void runJob(next)
  }

  async function enqueue(input: RecognitionInput): Promise<{ jobId: string }> {
    const jobId = jobIdGen()
    queue.push({ ...input, jobId, controller: new AbortController() })
    pump()
    return { jobId }
  }

  function cancel(jobId: string): void {
    const index = queue.findIndex((item) => item.jobId === jobId)
    if (index >= 0) {
      queue.splice(index, 1)
      publish({ jobId, phase: 'error', progress: 0, error: 'canceled' })
      return
    }
    if (running !== null && running.jobId === jobId) {
      running.controller.abort()
    }
  }

  function subscribe(cb: (event: JobEvent) => void): () => void {
    subscribers.add(cb)
    return () => {
      subscribers.delete(cb)
    }
  }

  /**
   * provider 可用性探测（OCR 缺语言包等）；whisper/text 恒可用。
   * Plan 6 T4：附带 diarization 可用性（模型就绪才可开启，Ruling U6 默认开）。
   */
  function engines(): EnginesPayload {
    const probeOptions = (engine: EngineId): RecognitionOptions => ({
      engine,
      language: 'auto',
      backend: 'auto',
      diarize: false,
      timestamps: true,
      markUncertain: true,
      punctuation: true,
      normalizeText: true,
      outputs: []
    })
    const statuses: EngineStatus[] = []
    for (const provider of Object.values(deps.providers)) {
      if (!provider) continue
      const check = provider.supports(probeOptions(provider.id))
      const status: EngineStatus = check.ok
        ? { id: provider.id, label: provider.label, available: true }
        : { id: provider.id, label: provider.label, available: false, reason: check.reason }
      // R2：sherpa 质量引擎无词级时间戳，UI 据此显示「近似时间轴」提示
      if (provider.approxTimeline === true) status.approxTimeline = true
      statuses.push(status)
    }
    const diarization: DiarizationStatus =
      deps.diarizer === undefined
        ? { available: false, reason: 'speaker diarization is not configured' }
        : deps.diarizer.availability()
    return { engines: statuses, diarization }
  }

  return { enqueue, cancel, subscribe, engines }
}
