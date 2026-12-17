import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { RecognitionOptions } from '../src/shared/recognition'
import { createSherpaProvider } from '../src/main/services/providers/tts-sherpa'
import {
  createSherpaAsrProvider,
  findAsrModel
} from '../src/main/services/providers/sherpa-asr'

/**
 * sherpa-onnx 质量 ASR provider（Plan 4 T8 → Plan 5 T5 worker 化）：
 * - 本文件保留 provider 表面契约：模型激活判定（findAsrModel）、supports 原因、
 *   输入类型守卫、以及真实集成测试（识别在真实 worker_threads 中完成）；
 * - 协议矩阵（init/ready/recognize/result/error/超时/崩退重启）与 wav 解析、
 *   worker 配置形状见 sherpa-asr-worker.test.ts；
 * - 主线程不再 createRequire sherpa-onnx-node：真实 IT 经由默认 worker 路径执行
 *   （sherpa-asr-worker.mjs，与本源文件同目录；vitest 下解析到 src 目录）。
 */

const modelsDir = join(process.cwd(), 'resources', 'models')
/**
 * 真实 IT 的语音夹具独立放在 test/.tmp-asr/（**不用** test/.tmp-media：
 * media-service.test.ts 的 afterAll 会整目录删除 .tmp-media，并行跑套件会互踩）。
 * 夹具缺失时用 tts-zh 的 sherpa VITS（经 TTS worker provider）现场合成，
 * 再经 ffmpeg 归一为 16k 单声道 wav —— 不在测试主线程 require 原生模块。
 */
const asrTmp = join(process.cwd(), 'test', '.tmp-asr')
const speechWav = join(asrTmp, 'speech.wav')
const ffmpegBin = join(process.cwd(), 'resources', 'bin', 'ffmpeg.exe')
const ffprobeBin = join(process.cwd(), 'resources', 'bin', 'ffprobe.exe')
const ttsDir = join(modelsDir, 'tts-zh')
const sensevoiceDir = join(modelsDir, 'sensevoice')
const hasSenseVoice =
  existsSync(join(sensevoiceDir, 'tokens.txt')) &&
  (existsSync(join(sensevoiceDir, 'model.int8.onnx')) || existsSync(join(sensevoiceDir, 'model.onnx')))
const hasTtsVits =
  existsSync(join(ttsDir, 'model.onnx')) &&
  existsSync(join(ttsDir, 'tokens.txt')) &&
  existsSync(join(ttsDir, 'lexicon.txt'))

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

// ---------------------------------------------------------------- fixtures

let base = ''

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
})

afterAll(async () => {
  await rm(base, { recursive: true, force: true })
})

// ------------------------------------------------------------- model pick

describe('findAsrModel（模型激活判定）', () => {
  it('sensevoice：int8 优先（model.int8.onnx），tokens.txt 必需', () => {
    const model = findAsrModel(base, 'sensevoice')
    expect(model).not.toBeNull()
    expect(model!.dir).toBe(join(base, 'sensevoice'))
    expect(model!.model.endsWith('model.int8.onnx')).toBe(true)
    expect(model!.tokens).toBe(join(base, 'sensevoice', 'tokens.txt'))
  })

  it('paraformer：仅有 fp32 model.onnx 时激活', () => {
    const model = findAsrModel(base, 'paraformer-zh')
    expect(model).not.toBeNull()
    expect(model!.model.endsWith('model.onnx')).toBe(true)
  })

  it('空目录 → null（supports 报 model missing）', () => {
    expect(findAsrModel(join(base, 'nowhere'), 'sensevoice')).toBeNull()
  })
})

// ---------------------------------------------------------------- supports

describe('createSherpaAsrProvider.supports', () => {
  it('引擎匹配 + 模型目录激活判定（缺失 → false 带原因）', () => {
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
})

// --------------------------------------------------------- input guards

describe('createSherpaAsrProvider.recognize 守卫（不启动 worker）', () => {
  it('缺模型目录 → recognize 抛错；非 media 输入抛错', async () => {
    const missing = createSherpaAsrProvider({
      engineId: 'sensevoice',
      modelsDir: join(base, 'nowhere')
    })
    await expect(
      missing.recognize({ kind: 'media', path: join(base, 'tone.wav') }, ctxOf())
    ).rejects.toThrow('sherpa asr model not found')
    const provider = createSherpaAsrProvider({ engineId: 'sensevoice', modelsDir: base })
    await expect(
      provider.recognize({ kind: 'text', path: join(base, 'tone.wav') }, ctxOf())
    ).rejects.toThrow('only supports media input')
  })
})

// ---------------------------------------------------------------- real IT

/** 用 tts-zh（sherpa VITS，经 TTS worker provider）合成语音夹具，ffmpeg 归一为 16k 单声道 wav */
async function generateSpeechFixture(): Promise<void> {
  const provider = createSherpaProvider({ modelsDir, ffprobeBin })
  await mkdir(asrTmp, { recursive: true })
  const raw = join(asrTmp, 'tts-raw.wav')
  await provider.synthesize('你好，欢迎使用 Aurora 学习助手。这是一段语音识别测试。', {
    language: 'zh',
    wavPath: raw
  })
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
  'sensevoice real integration（worker 化后默认路径：真实 worker_threads 解码）',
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
