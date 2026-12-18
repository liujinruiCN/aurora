import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { TranscriptDoc, TranscriptSegment } from '../src/shared/transcript'
import { assignSpeakers } from '../src/shared/transcript/speakers'
import {
  findDiarizationModels,
  createSherpaDiarizer,
  DIARIZATION_THRESHOLD,
  DIARIZE_SEG_DIR,
  SPEAKER_EMBED_DIR,
  type SherpaDiarizer
} from '../src/main/services/providers/sherpa-diarize'
import type { SherpaAsrWorkerHandle } from '../src/main/services/providers/sherpa-asr'
import {
  buildDiarizationConfig,
  DIARIZATION_DEFAULT_THRESHOLD
} from '../src/main/services/providers/sherpa-asr-worker.mjs'
import { parseWav16Mono } from '../src/main/services/providers/wav16.mjs'

/**
 * 说话人分离（Plan 6 T4 / issue #9）：
 * - 模型激活判定（findDiarizationModels）；
 * - worker diarization config 字段形状（sherpa-onnx-node types.js 口径）；
 * - worker 客户端协议（FakeWorker：init/ready → diarize/result/error、超时、重启）；
 * - 真实 IT：SAPI 双音色合成 → ffmpeg 拼接 → 真 diarization（模型缺失时 skipIf；
 *   只有 1 个音色时退化为结构断言：turns 非空且 ≥1 说话人）。
 */

const tempDirs: string[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterAll(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

/** 造一份最小 diarize 模型目录（激活/加载判定只看 onnx 文件存在性） */
async function makeDiarizeModels(
  root: string,
  opts: { seg?: boolean; emb?: boolean } = {}
): Promise<string> {
  const modelsDir = join(root, 'models')
  if (opts.seg !== false) {
    await mkdir(join(modelsDir, DIARIZE_SEG_DIR), { recursive: true })
    await writeFile(join(modelsDir, DIARIZE_SEG_DIR, 'model.onnx'), 'seg', 'utf8')
  }
  if (opts.emb !== false) {
    await mkdir(join(modelsDir, SPEAKER_EMBED_DIR), { recursive: true })
    await writeFile(join(modelsDir, SPEAKER_EMBED_DIR, 'model.onnx'), 'emb', 'utf8')
  }
  return modelsDir
}

type Listener = (...args: unknown[]) => void

/** 假 worker：记录下行消息，测试侧注入上行事件 */
class FakeWorker implements SherpaAsrWorkerHandle {
  readonly sent: Array<Record<string, unknown>> = []
  terminated = false
  private readonly listeners = new Map<string, Listener[]>()

  constructor(readonly path: string) {}

  on(event: string, listener: Listener): this {
    const list = this.listeners.get(event) ?? []
    list.push(listener)
    this.listeners.set(event, list)
    return this
  }

  postMessage(message: unknown): void {
    this.sent.push(message as Record<string, unknown>)
  }

  terminate(): Promise<number> {
    this.terminated = true
    return Promise.resolve(0)
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }
}

const tick = (times = 3): Promise<void> =>
  new Promise((resolve) => {
    let count = 0
    const step = (): void => {
      count += 1
      if (count >= times) resolve()
      else setTimeout(step, 0)
    }
    setTimeout(step, 0)
  })

// ------------------------------------------------------------------ models

describe('findDiarizationModels', () => {
  it('分段与嵌入目录都含 *.onnx 才返回路径（model.onnx 优先）', async () => {
    const root = await tempDir('aurora-diarmodels-')
    const empty = join(root, 'empty')
    expect(findDiarizationModels(empty)).toBeNull()

    const onlySeg = await makeDiarizeModels(join(root, 'a'), { emb: false })
    expect(findDiarizationModels(onlySeg)).toBeNull()

    const onlyEmb = await makeDiarizeModels(join(root, 'b'), { seg: false })
    expect(findDiarizationModels(onlyEmb)).toBeNull()

    const modelsDir = await makeDiarizeModels(join(root, 'c'))
    expect(findDiarizationModels(modelsDir)).toEqual({
      seg: join(modelsDir, DIARIZE_SEG_DIR, 'model.onnx'),
      emb: join(modelsDir, SPEAKER_EMBED_DIR, 'model.onnx')
    })
  })
})

describe('buildDiarizationConfig', () => {
  it('字段形状与 sherpa-onnx-node types.js 一致：segmentation.pyannote / embedding / clustering', () => {
    const config = buildDiarizationConfig({
      segmentationModel: 'D:/models/diarize-seg/model.onnx',
      embeddingModel: 'D:/models/speaker-embed/model.onnx'
    })
    expect(config).toEqual({
      segmentation: {
        pyannote: { model: 'D:/models/diarize-seg/model.onnx' },
        numThreads: 1,
        provider: 'cpu',
        debug: 0
      },
      embedding: {
        model: 'D:/models/speaker-embed/model.onnx',
        numThreads: 1,
        provider: 'cpu',
        debug: 0
      },
      clustering: { numClusters: -1, threshold: 0.5 }
    })
    expect(DIARIZATION_DEFAULT_THRESHOLD).toBe(0.5)
    expect(DIARIZATION_THRESHOLD).toBe(0.5)
  })

  it('阈值可覆盖；非法阈值回退默认', () => {
    expect(
      (buildDiarizationConfig({ segmentationModel: 's', embeddingModel: 'e', threshold: 0.7 }) as {
        clustering: { threshold: number; numClusters: number }
      }).clustering
    ).toEqual({ numClusters: -1, threshold: 0.7 })
    expect(
      (buildDiarizationConfig({ segmentationModel: 's', embeddingModel: 'e', threshold: -1 }) as {
        clustering: { threshold: number }
      }).clustering.threshold
    ).toBe(0.5)
  })
})

// ------------------------------------------------------------------ client protocol

interface Harness {
  worker: FakeWorker
  diarizer: SherpaDiarizer
  modelsDir: string
}

async function harness(opts: { timeoutMs?: number } = {}): Promise<Harness> {
  const root = await tempDir('aurora-diarizer-')
  const modelsDir = await makeDiarizeModels(root)
  const worker = new FakeWorker('sherpa-asr-worker.mjs')
  const diarizer = createSherpaDiarizer({
    modelsDir,
    workerFactory: (path) => {
      expect(path).toBeTruthy()
      return worker
    },
    timeoutMs: opts.timeoutMs ?? 5000
  })
  return { worker, diarizer, modelsDir }
}

const WAV_PATH = 'D:/tmp/job-1.wav'

describe('createSherpaDiarizer (fake worker)', () => {
  it('availability：模型缺失时 false + reason，就绪 true', async () => {
    const root = await tempDir('aurora-diaravail-')
    const empty = createSherpaDiarizer({ modelsDir: join(root, 'none') })
    expect(empty.availability().available).toBe(false)
    expect(empty.availability().reason).toContain(DIARIZE_SEG_DIR)
    const modelsDir = await makeDiarizeModels(root)
    const ready = createSherpaDiarizer({ modelsDir })
    expect(ready.availability()).toEqual({ available: true })
  })

  it('模型缺失：diarize 直接拒绝且不创建 worker', async () => {
    const root = await tempDir('aurora-diarmiss-')
    let factoryCalls = 0
    const diarizer = createSherpaDiarizer({
      modelsDir: join(root, 'none'),
      workerFactory: () => {
        factoryCalls += 1
        return new FakeWorker('w')
      }
    })
    await expect(diarizer.diarize(WAV_PATH)).rejects.toThrow(/diarization model missing/)
    expect(factoryCalls).toBe(0)
  })

  it('init（diarization config）→ ready → diarize → result turns；同配置复用 worker', async () => {
    const h = await harness()
    const promise = h.diarizer.diarize(WAV_PATH)
    await tick()
    expect(h.worker.sent[0]).toEqual({
      type: 'init',
      config: {
        diarization: {
          segmentationModel: join(h.modelsDir, DIARIZE_SEG_DIR, 'model.onnx'),
          embeddingModel: join(h.modelsDir, SPEAKER_EMBED_DIR, 'model.onnx'),
          threshold: 0.5
        }
      }
    })
    h.worker.emit('message', { type: 'ready' })
    await tick()
    expect(h.worker.sent[1]).toMatchObject({ type: 'diarize', wavPath: WAV_PATH, threshold: 0.5 })
    const id = h.worker.sent[1]!.id
    h.worker.emit('message', {
      type: 'result',
      id,
      turns: [
        { start: 0, end: 2.5, speaker: 0 },
        { start: 2.5, end: 6, speaker: 1 },
        { start: 4, end: 5, speaker: 0 }
      ]
    })
    await expect(promise).resolves.toEqual([
      { start: 0, end: 2.5, speaker: 0 },
      { start: 2.5, end: 6, speaker: 1 },
      { start: 4, end: 5, speaker: 0 }
    ])

    // 第二次调用：同配置复用（不再 init），只新增 diarize 消息
    const second = h.diarizer.diarize(WAV_PATH)
    await tick()
    const diarizeMessages = h.worker.sent.filter((message) => message.type === 'diarize')
    expect(diarizeMessages).toHaveLength(2)
    expect(h.worker.sent.filter((message) => message.type === 'init')).toHaveLength(1)
    h.worker.emit('message', { type: 'result', id: h.worker.sent.at(-1)!.id, turns: [] })
    await expect(second).resolves.toEqual([])
  })

  it('失败结果防御：非法 turn 项被丢弃', async () => {
    const h = await harness()
    const promise = h.diarizer.diarize(WAV_PATH)
    await tick()
    h.worker.emit('message', { type: 'ready' })
    await tick()
    h.worker.emit('message', {
      type: 'result',
      id: h.worker.sent[1]!.id,
      turns: [{ start: 0, end: 1, speaker: 0 }, { start: 'x', end: 1, speaker: 0 }, null]
    })
    await expect(promise).resolves.toEqual([{ start: 0, end: 1, speaker: 0 }])
  })

  it('带 id 的 error：拒绝本次请求，worker 保持可用', async () => {
    const h = await harness()
    const promise = h.diarizer.diarize(WAV_PATH)
    await tick()
    h.worker.emit('message', { type: 'ready' })
    await tick()
    h.worker.emit('message', { type: 'error', id: h.worker.sent[1]!.id, message: 'bad wav' })
    await expect(promise).rejects.toThrow('bad wav')

    const retry = h.diarizer.diarize(WAV_PATH)
    await tick()
    expect(h.worker.sent.filter((message) => message.type === 'init')).toHaveLength(1)
    h.worker.emit('message', { type: 'result', id: h.worker.sent.at(-1)!.id, turns: [] })
    await expect(retry).resolves.toEqual([])
  })

  it('init 失败（无 id 错误）：抛 sherpa-worker-failed；下次调用尝试一次重启', async () => {
    const root = await tempDir('aurora-diarrestart-')
    const modelsDir = await makeDiarizeModels(root)
    const workers: FakeWorker[] = []
    const diarizer = createSherpaDiarizer({
      modelsDir,
      workerFactory: () => {
        const worker = new FakeWorker('w')
        workers.push(worker)
        return worker
      },
      timeoutMs: 5000
    })
    const first = diarizer.diarize(WAV_PATH)
    await tick()
    expect(workers).toHaveLength(1)
    workers[0]!.emit('message', { type: 'error', message: 'sherpa-worker-failed: init boom' })
    await expect(first).rejects.toThrow(/sherpa-worker-failed/)

    const second = diarizer.diarize(WAV_PATH)
    await tick()
    expect(workers).toHaveLength(2)
    workers[1]!.emit('message', { type: 'ready' })
    await tick()
    workers[1]!.emit('message', { type: 'result', id: workers[1]!.sent[1]!.id, turns: [] })
    await expect(second).resolves.toEqual([])
  })

  it('超时：抛 timeout 并终止 worker', async () => {
    const h = await harness({ timeoutMs: 30 })
    await expect(h.diarizer.diarize(WAV_PATH)).rejects.toThrow(/timeout/)
    expect(h.worker.terminated).toBe(true)
  })

  it('取消：aborted signal 拒绝 canceled', async () => {
    const h = await harness()
    const controller = new AbortController()
    controller.abort()
    await expect(h.diarizer.diarize(WAV_PATH, { signal: controller.signal })).rejects.toThrow(
      'canceled'
    )
    expect(h.worker.sent).toHaveLength(0)
  })
})

// ------------------------------------------------------------------ real integration

const repoModelsDir = join(process.cwd(), 'resources', 'models')
const realModels = findDiarizationModels(repoModelsDir)
const ffmpegBin = join(process.cwd(), 'resources', 'bin', 'ffmpeg.exe')
const hasFfmpeg = existsSync(ffmpegBin)
const workDir = join(process.cwd(), 'test', '.tmp-diarize')

/** 枚举 SAPI 音色（name|culture）；PowerShell 不可用返回空表 */
function listSapiVoices(): Array<{ name: string; culture: string }> {
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name + '|' + $_.VoiceInfo.Culture.Name }"
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 60_000 }
    )
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.includes('|'))
      .map((line) => {
        const [name = '', culture = ''] = line.split('|')
        return { name, culture }
      })
  } catch {
    return []
  }
}

/** 用指定音色合成一句话到 wav（单引号路径字面量，PowerShell 规则双写） */
function synthesize(text: string, voice: string, wavPath: string, textPath: string): void {
  writeFileSync(textPath, `\uFEFF${text}`, 'utf8')
  const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`
  const script = [
    `$ErrorActionPreference='Stop'`,
    `$t=Get-Content -Raw -LiteralPath ${quote(textPath)}`,
    `Add-Type -AssemblyName System.Speech`,
    `$s=New-Object System.Speech.Synthesis.SpeechSynthesizer`,
    `$s.SelectVoice(${quote(voice)})`,
    `$s.SetOutputToWaveFile(${quote(wavPath)})`,
    `$s.Speak($t)`,
    `$s.Dispose()`
  ].join('; ')
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'ignore',
    windowsHide: true,
    timeout: 120_000
  })
}

describe.skipIf(!hasFfmpeg || realModels === null)(
  'real diarization（SAPI 双音色合成 → 真 sherpa diarization）',
  () => {
    it(
      '双说话人夹具：分离出 ≥2 说话人，assignSpeakers 把两段分给不同说话人',
      async () => {
        await rm(workDir, { recursive: true, force: true })
        mkdirSync(workDir, { recursive: true })
        const voices = listSapiVoices()
        const voiceA = voices.find((voice) => voice.culture.startsWith('zh')) ?? voices[0]
        const voiceB = voices.find((voice) => voice.name !== voiceA?.name)
        // 少于两个音色：无法构造双说话人夹具 → 结构断言（turns 非空 + ≥1 说话人）
        const twoSpeakers = voiceA !== undefined && voiceB !== undefined

        const wavA = join(workDir, 'a.wav')
        const wavB = join(workDir, 'b.wav')
        synthesize(
          '今天下午我们去公园散步，然后一起喝咖啡聊聊天。',
          voiceA?.name ?? 'Microsoft Huihui Desktop',
          wavA,
          join(workDir, 'a.txt')
        )
        synthesize(
          'This afternoon I would like to review the meeting notes and prepare the slides.',
          voiceB?.name ?? voiceA?.name ?? 'Microsoft Zira Desktop',
          wavB,
          join(workDir, 'b.txt')
        )
        const durationA = parseWav16Mono(await readFile(wavA)).durationSeconds
        const durationB = parseWav16Mono(await readFile(wavB)).durationSeconds
        const combined = join(workDir, 'two-speakers.wav')
        execFileSync(
          ffmpegBin,
          [
            '-y',
            '-v',
            'error',
            '-i',
            wavA,
            '-i',
            wavB,
            '-filter_complex',
            '[0:a]aresample=16000,aformat=channel_layouts=mono[a0];[1:a]aresample=16000,aformat=channel_layouts=mono[a1];[a0][a1]concat=n=2:v=0:a=1[out]',
            '-map',
            '[out]',
            '-ac',
            '1',
            '-ar',
            '16000',
            combined
          ],
          { stdio: 'ignore' }
        )
        const total = durationA + durationB

        const diarizer = createSherpaDiarizer({ modelsDir: repoModelsDir })
        const turns = await diarizer.diarize(combined)
        expect(turns.length).toBeGreaterThan(0)
        const speakers = new Set(turns.map((turn) => turn.speaker))
        if (twoSpeakers) {
          expect(speakers.size).toBeGreaterThanOrEqual(2)
        } else {
          expect(speakers.size).toBeGreaterThanOrEqual(1)
        }

        // 夹具转写：两段各对应一句话；按 turn 重叠标注后两段说话人不同
        const segments: TranscriptSegment[] = [
          { text: '今天下午我们去公园散步，然后一起喝咖啡聊聊天。', start: 0, end: durationA, words: [] },
          {
            text: 'This afternoon I would like to review the meeting notes and prepare the slides.',
            start: durationA,
            end: total,
            words: []
          }
        ]
        const doc: TranscriptDoc = { version: 1, segments }
        const annotated = (
          await diarizer.diarize(combined).then((again) => assignSpeakers(doc, again))
        ).segments
        expect(annotated[0]!.speaker).toBeGreaterThanOrEqual(1)
        expect(annotated[1]!.speaker).toBeGreaterThanOrEqual(1)
        if (twoSpeakers) {
          expect(annotated[0]!.speaker).not.toBe(annotated[1]!.speaker)
        }
        diarizer.dispose()
      },
      180_000
    )
  }
)
