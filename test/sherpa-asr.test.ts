import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { RecognitionOptions } from '../src/shared/recognition'
import type { TranscriptDoc } from '../src/shared/transcript'
import {
  buildSherpaAsrConfig,
  createSherpaAsrProvider,
  findAsrModel,
  parseWav16Mono,
  WAV_FORMAT_ERROR,
  type SherpaAsrModuleLike,
  type SherpaOfflineRecognizerLike,
  type SherpaOfflineStreamLike
} from '../src/main/services/providers/sherpa-asr'

const modelsDir = join(process.cwd(), 'resources', 'models')
/**
 * 真实 IT 的语音夹具独立放在 test/.tmp-asr/（**不用** test/.tmp-media：
 * media-service.test.ts 的 afterAll 会整目录删除 .tmp-media，并行跑套件会互踩）。
 * 夹具缺失时用 tts-zh 的 sherpa VITS 现场合成，再经 ffmpeg 归一为 16k 单声道。
 */
const asrTmp = join(process.cwd(), 'test', '.tmp-asr')
const speechWav = join(asrTmp, 'speech.wav')
const ffmpegBin = join(process.cwd(), 'resources', 'bin', 'ffmpeg.exe')
const ttsDir = join(modelsDir, 'tts-zh')
const sensevoiceDir = join(modelsDir, 'sensevoice')
const hasSenseVoice =
  existsSync(join(sensevoiceDir, 'tokens.txt')) &&
  (existsSync(join(sensevoiceDir, 'model.int8.onnx')) || existsSync(join(sensevoiceDir, 'model.onnx')))
const hasTtsVits =
  existsSync(join(ttsDir, 'model.onnx')) &&
  existsSync(join(ttsDir, 'tokens.txt')) &&
  existsSync(join(ttsDir, 'lexicon.txt'))

// ---------------------------------------------------------------- wav helpers

interface WavSpec {
  audioFormat?: number
  channels?: number
  sampleRate?: number
  bitsPerSample?: number
  data: Buffer
}

/** 手写 RIFF/WAVE 头（测试可构造 stereo / float 等非法组合） */
function buildWav(spec: WavSpec): Buffer {
  const audioFormat = spec.audioFormat ?? 1
  const channels = spec.channels ?? 1
  const sampleRate = spec.sampleRate ?? 16000
  const bitsPerSample = spec.bitsPerSample ?? 16
  const blockAlign = (channels * bitsPerSample) / 8
  const buf = Buffer.alloc(44 + spec.data.length)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + spec.data.length, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(audioFormat, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * blockAlign, 28)
  buf.writeUInt16LE(blockAlign, 32)
  buf.writeUInt16LE(bitsPerSample, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(spec.data.length, 40)
  spec.data.copy(buf, 44)
  return buf
}

/** 单声道 16-bit PCM 采样（-1..1）→ Buffer */
function pcm16(samples: number[]): Buffer {
  const buf = Buffer.alloc(samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i] ?? 0)) * 32767), i * 2)
  }
  return buf
}

function recognitionOptions(engine: RecognitionOptions['engine']): RecognitionOptions {
  return {
    engine,
    language: 'zh',
    backend: 'auto',
    diarize: false,
    timestamps: true,
    markUncertain: true,
    punctuation: true,
    normalizeText: true,
    outputs: []
  }
}

function ctxOf(signal?: AbortSignal): {
  onProgress: (progress: number) => void
  signal: AbortSignal
} {
  return { onProgress: () => undefined, signal: signal ?? new AbortController().signal }
}

interface FakeModuleState {
  configs: Record<string, unknown>[]
  accepted: { samples: Float32Array; sampleRate: number }[]
  constructCount: number
}

/** 注入用 fake sherpa-onnx-node：记录 config / 波形，结果文本可编程，decode 钩子可编排中止 */
function fakeModule(options: {
  text: string
  onDecode?: () => void
}): { module: SherpaAsrModuleLike; state: FakeModuleState } {
  const state: FakeModuleState = { configs: [], accepted: [], constructCount: 0 }
  const module: SherpaAsrModuleLike = {
    OfflineRecognizer: class implements SherpaOfflineRecognizerLike {
      constructor(config: Record<string, unknown>) {
        state.constructCount += 1
        state.configs.push(config)
      }
      createStream(): SherpaOfflineStreamLike {
        return {
          acceptWaveform: (obj) => {
            state.accepted.push(obj)
          }
        }
      }
      decode(): void {
        options.onDecode?.()
      }
      getResult(): { text: string } {
        return { text: options.text }
      }
    } as unknown as new (config: Record<string, unknown>) => SherpaOfflineRecognizerLike
  }
  return { module, state }
}

// ---------------------------------------------------------------- fixtures

let base = ''
let wavPath = ''

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'aurora-sherpa-asr-'))
  // sensevoice：int8 优先选择
  await mkdir(join(base, 'sensevoice'), { recursive: true })
  await writeFile(join(base, 'sensevoice', 'model.int8.onnx'), '')
  await writeFile(join(base, 'sensevoice', 'model.onnx'), '')
  await writeFile(join(base, 'sensevoice', 'tokens.txt'), '')
  // paraformer：只有 fp32
  await mkdir(join(base, 'paraformer-zh'), { recursive: true })
  await writeFile(join(base, 'paraformer-zh', 'model.onnx'), '')
  await writeFile(join(base, 'paraformer-zh', 'tokens.txt'), '')
  // 1 秒 16k 单声道测试 wav（非静音：正弦波）
  const samples = Array.from({ length: 16000 }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / 16000))
  wavPath = join(base, 'tone-1s.wav')
  await writeFile(wavPath, buildWav({ data: pcm16(samples) }))
})

afterAll(async () => {
  await rm(base, { recursive: true, force: true })
})

// ---------------------------------------------------------------- wav parser

describe('parseWav16Mono', () => {
  it('解析单声道 16-bit PCM：采样与时长正确', () => {
    const parsed = parseWav16Mono(buildWav({ data: pcm16([0, 0.5, -0.5, 1]) }))
    expect(parsed.sampleRate).toBe(16000)
    expect(parsed.samples.length).toBe(4)
    expect(parsed.samples[0]).toBe(0)
    expect(parsed.samples[1]).toBeCloseTo(0.5, 3)
    expect(parsed.samples[2]).toBeCloseTo(-0.5, 3)
    expect(parsed.samples[3]).toBeCloseTo(1, 3)
    expect(parsed.durationSeconds).toBeCloseTo(4 / 16000, 6)
  })

  it('立体声 → 明确错误（must be mono）', () => {
    const stereo = buildWav({ channels: 2, data: pcm16([0, 0, 0, 0]) })
    expect(() => parseWav16Mono(stereo)).toThrow(/must be mono \(got 2 channels\)/)
  })

  it('IEEE float wav → 明确错误（got IEEE float）', () => {
    const floatWav = buildWav({ audioFormat: 3, bitsPerSample: 32, data: Buffer.alloc(8) })
    expect(() => parseWav16Mono(floatWav)).toThrow(/must be PCM 16-bit \(got IEEE float\)/)
  })

  it('24-bit PCM → 明确错误（got 24-bit）', () => {
    const wav24 = buildWav({ bitsPerSample: 24, data: Buffer.alloc(6) })
    expect(() => parseWav16Mono(wav24)).toThrow(/must be PCM 16-bit \(got 24-bit\)/)
  })

  it('非 RIFF / 缺 data chunk → 带前缀的明确错误', () => {
    expect(() => parseWav16Mono(Buffer.from('not a wav file at all'))).toThrow(
      new RegExp(WAV_FORMAT_ERROR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    )
    const noData = buildWav({ data: Buffer.alloc(0) }).subarray(0, 40)
    noData.writeUInt32LE(0x7fffffff, 4) // 防止越界读
    expect(() => parseWav16Mono(Buffer.from(noData))).toThrow(/missing fmt chunk|missing data chunk/)
  })
})

// ---------------------------------------------------------------- config shape

function fakeModel(dir: string, fileName = 'model.int8.onnx'): {
  dir: string
  model: string
  tokens: string
} {
  return { dir, model: join(dir, fileName), tokens: join(dir, 'tokens.txt') }
}

describe('buildSherpaAsrConfig', () => {
  it('sensevoice：senseVoice 子配置 + language + useInverseTextNormalization + tokens', () => {
    const config = buildSherpaAsrConfig({
      engineId: 'sensevoice',
      model: fakeModel('/models/sensevoice'),
      language: 'zh',
      sampleRate: 16000
    })
    expect(config).toMatchObject({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        senseVoice: {
          model: join('/models/sensevoice', 'model.int8.onnx'),
          language: 'zh',
          useInverseTextNormalization: 1
        },
        tokens: join('/models/sensevoice', 'tokens.txt'),
        numThreads: 1
      }
    })
  })

  it('sensevoice：不支持的语言收敛 auto', () => {
    const config = buildSherpaAsrConfig({
      engineId: 'sensevoice',
      model: fakeModel('/models/sensevoice'),
      language: 'fr'
    })
    const modelConfig = config['modelConfig'] as { senseVoice: { language: string } }
    expect(modelConfig.senseVoice.language).toBe('auto')
  })

  it('paraformer：paraformer 子配置，无 senseVoice 键', () => {
    const config = buildSherpaAsrConfig({
      engineId: 'paraformer-zh',
      model: fakeModel('/models/paraformer-zh', 'model.onnx'),
      language: 'en'
    })
    const modelConfig = config['modelConfig'] as Record<string, unknown>
    expect(modelConfig).toMatchObject({
      paraformer: { model: join('/models/paraformer-zh', 'model.onnx') },
      tokens: join('/models/paraformer-zh', 'tokens.txt'),
      numThreads: 1
    })
    expect(modelConfig['senseVoice']).toBeUndefined()
  })
})

// ---------------------------------------------------------------- provider

describe('createSherpaAsrProvider', () => {
  it('sensevoice：模型激活（int8 优先）、config 正确、结果映射为单段 0..duration', async () => {
    const { module, state } = fakeModule({ text: ' 你好世界 ' })
    const provider = createSherpaAsrProvider({
      engineId: 'sensevoice',
      modelsDir: base,
      loadModule: () => module
    })
    const model = findAsrModel(base, 'sensevoice')
    expect(model?.model.endsWith('model.int8.onnx')).toBe(true)

    const doc = await provider.recognize(
      { kind: 'media', path: wavPath },
      ctxOf(),
      { language: 'zh', timestamps: true }
    )
    expect(doc).toEqual({
      version: 1,
      segments: [{ text: '你好世界', start: 0, end: 1, words: [] }]
    } satisfies TranscriptDoc)

    // config 形状 + 波形透传（实际采样率）
    expect(state.configs).toHaveLength(1)
    expect(state.configs[0]).toMatchObject({
      modelConfig: { senseVoice: { language: 'zh', useInverseTextNormalization: 1 }, numThreads: 1 }
    })
    expect(state.accepted).toHaveLength(1)
    expect(state.accepted[0]!.samples.length).toBe(16000)
    expect(state.accepted[0]!.sampleRate).toBe(16000)
  })

  it('paraformer：config 形状正确、文本映射', async () => {
    const { module, state } = fakeModule({ text: '质量识别测试' })
    const provider = createSherpaAsrProvider({
      engineId: 'paraformer-zh',
      modelsDir: base,
      loadModule: () => module
    })
    const doc = await provider.recognize({ kind: 'media', path: wavPath }, ctxOf(), {
      language: 'zh'
    })
    expect(doc.segments).toHaveLength(1)
    expect(doc.segments[0]!.text).toBe('质量识别测试')
    const modelConfig = state.configs[0]?.['modelConfig'] as Record<string, unknown>
    expect(modelConfig['paraformer']).toEqual({
      model: join(base, 'paraformer-zh', 'model.onnx')
    })
  })

  it('空结果 → segments 为空；识别器缓存按语言复用', async () => {
    const { module, state } = fakeModule({ text: '   ' })
    const provider = createSherpaAsrProvider({
      engineId: 'sensevoice',
      modelsDir: base,
      loadModule: () => module
    })
    const empty = await provider.recognize({ kind: 'media', path: wavPath }, ctxOf(), {
      language: 'zh'
    })
    expect(empty).toEqual({ version: 1, segments: [] })
    // 同语言第二次复用同一识别器；切换语言重建
    await provider.recognize({ kind: 'media', path: wavPath }, ctxOf(), { language: 'zh' })
    expect(state.constructCount).toBe(1)
    await provider.recognize({ kind: 'media', path: wavPath }, ctxOf(), { language: 'en' })
    expect(state.constructCount).toBe(2)
  })

  it('supports：引擎匹配 + 模型目录激活判定（缺失 → false 带原因）', () => {
    const provider = createSherpaAsrProvider({ engineId: 'sensevoice', modelsDir: base })
    expect(provider.approxTimeline).toBe(true)
    expect(provider.supports(recognitionOptions('sensevoice'))).toEqual({ ok: true })
    const mismatch = provider.supports(recognitionOptions('whisper-base'))
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.reason).toContain("cannot run engine 'whisper-base'")

    const emptyDir = join(base, 'empty-models')
    const missing = createSherpaAsrProvider({ engineId: 'sensevoice', modelsDir: emptyDir })
    const check = missing.supports(recognitionOptions('sensevoice'))
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.reason).toContain('model missing: sensevoice')
  })

  it('缺模型目录 → recognize 抛错；非 media 输入抛错', async () => {
    const missing = createSherpaAsrProvider({
      engineId: 'sensevoice',
      modelsDir: join(base, 'nowhere'),
      loadModule: () => fakeModule({ text: 'x' }).module
    })
    await expect(missing.recognize({ kind: 'media', path: wavPath }, ctxOf())).rejects.toThrow(
      'sherpa asr model not found'
    )
    const provider = createSherpaAsrProvider({
      engineId: 'sensevoice',
      modelsDir: base,
      loadModule: () => fakeModule({ text: 'x' }).module
    })
    await expect(provider.recognize({ kind: 'text', path: wavPath }, ctxOf())).rejects.toThrow(
      'only supports media input'
    )
  })

  it('abort：解码前已中止 / 解码中中止 → canceled', async () => {
    const { module } = fakeModule({ text: 'x' })
    const provider = createSherpaAsrProvider({
      engineId: 'sensevoice',
      modelsDir: base,
      loadModule: () => module
    })
    const pre = new AbortController()
    pre.abort()
    await expect(
      provider.recognize({ kind: 'media', path: wavPath }, ctxOf(pre.signal))
    ).rejects.toThrow('canceled')

    const during = new AbortController()
    const aborting = fakeModule({
      text: 'x',
      onDecode: () => {
        during.abort()
      }
    })
    const provider2 = createSherpaAsrProvider({
      engineId: 'sensevoice',
      modelsDir: base,
      loadModule: () => aborting.module
    })
    await expect(
      provider2.recognize({ kind: 'media', path: wavPath }, ctxOf(during.signal))
    ).rejects.toThrow('canceled')
  })

  it('loadModule 失败 → recognize 传播原始错误', async () => {
    const provider = createSherpaAsrProvider({
      engineId: 'sensevoice',
      modelsDir: base,
      loadModule: () => {
        throw new Error('native addon unavailable')
      }
    })
    await expect(provider.recognize({ kind: 'media', path: wavPath }, ctxOf())).rejects.toThrow(
      'native addon unavailable'
    )
  })
})

// ---------------------------------------------------------------- real IT

/** 用 tts-zh（sherpa VITS）合成语音夹具，ffmpeg 归一为 16k 单声道 wav */
async function generateSpeechFixture(): Promise<void> {
  const require = createRequire(import.meta.url)
  const sherpa = require('sherpa-onnx-node') as {
    OfflineTts: new (config: unknown) => {
      generate(obj: { text: string; sid: number; speed: number }): {
        samples: Float32Array
        sampleRate: number
      }
    }
  }
  const tts = new sherpa.OfflineTts({
    model: {
      vits: {
        model: join(ttsDir, 'model.onnx'),
        tokens: join(ttsDir, 'tokens.txt'),
        lexicon: join(ttsDir, 'lexicon.txt')
      }
    },
    numThreads: 1
  })
  const audio = tts.generate({
    text: '你好，欢迎使用 Aurora 学习助手。这是一段语音识别测试。',
    sid: 0,
    speed: 1
  })
  await mkdir(asrTmp, { recursive: true })
  const raw = join(asrTmp, 'tts-raw.wav')
  await writeFile(
    raw,
    buildWav({ data: pcm16(Array.from(audio.samples)), sampleRate: audio.sampleRate })
  )
  try {
    execFileSync(ffmpegBin, ['-y', '-v', 'error', '-i', raw, '-ac', '1', '-ar', '16000', speechWav])
  } finally {
    await rm(raw, { force: true })
  }
}

// 采集期决定是否运行真实 IT：模型目录 +（现有夹具或可现场合成）
const canRunRealIt =
  hasSenseVoice &&
  existsSync(ffmpegBin) &&
  (existsSync(speechWav) || hasTtsVits)
if (hasSenseVoice && existsSync(ffmpegBin) && !existsSync(speechWav) && hasTtsVits) {
  await generateSpeechFixture()
}

describe.skipIf(!canRunRealIt || !existsSync(speechWav))(
  'sensevoice real integration (gated on model dir + test/.tmp-asr/speech.wav)',
  () => {
    it(
      'real wav → one segment with non-empty text (no word timestamps)',
      async () => {
        const provider = createSherpaAsrProvider({ engineId: 'sensevoice', modelsDir })
        const check = provider.supports(recognitionOptions('sensevoice'))
        expect(check.ok).toBe(true)
        const doc = await provider.recognize({ kind: 'media', path: speechWav }, ctxOf(), {
          language: 'zh'
        })
        expect(doc.segments).toHaveLength(1)
        const segment = doc.segments[0]!
        expect(segment.text.length).toBeGreaterThan(0)
        expect(segment.start).toBe(0)
        expect(segment.end).toBeGreaterThan(0)
        expect(segment.words).toEqual([])
        // 供报告记录真实转写样本
        console.log(`[sensevoice IT] text="${segment.text}" duration=${segment.end.toFixed(2)}s`)
      },
      240000
    )
  }
)
