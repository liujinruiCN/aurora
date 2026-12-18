import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RecognitionOptions } from '../src/shared/recognition'
import type { TranscriptDoc } from '../src/shared/transcript'
import {
  createWhisperProvider,
  parseWhisperJson,
  type WhisperRun
} from '../src/main/services/providers/whisper-cli'

const bins = join(process.cwd(), 'resources', 'bin')
const whisperBin = join(bins, 'whisper', 'whisper-cli.exe')
const whisperModel = join(process.cwd(), 'resources', 'models', 'ggml-base.bin')
const ffmpegBin = join(bins, 'ffmpeg.exe')
const hasWhisperAssets =
  existsSync(whisperBin) && existsSync(whisperModel) && existsSync(ffmpegBin)
// CPU 密集真跑：默认套件跳过，`npm run test:whisper`（scripts/run-whisper-it.mjs）置 1 解锁
const whisperItEnabled = process.env['AURORA_RUN_WHISPER_IT'] === '1'
const runWhisperIt = hasWhisperAssets && whisperItEnabled

/** 构造 token（timestamps 字符串不参与解析，offsets 为毫秒整数） */
function token(text: string, from: number, to: number, p: number): Record<string, unknown> {
  return {
    text,
    timestamps: { from: '00:00:00,000', to: '00:00:00,000' },
    offsets: { from, to },
    id: 0,
    p,
    t_dtw: -1
  }
}

const FIXTURE = JSON.stringify({
  systeminfo: 'fixture',
  model: { type: 'base' },
  params: { language: 'en' },
  result: { language: 'en' },
  transcription: [
    // [_BEG_] 占位段：空 text → 跳过
    {
      timestamps: { from: '00:00:00,000', to: '00:00:00,000' },
      offsets: { from: 0, to: 0 },
      text: '   ',
      tokens: [token('[_BEG_]', 0, 0, 1)]
    },
    // 正常段：空格前缀分词 + CJK 逐 token 断词 + 特殊 token 跳过
    {
      timestamps: { from: '00:00:00,000', to: '00:00:02,000' },
      offsets: { from: 0, to: 2000 },
      text: ' Hello world 你好',
      tokens: [
        token(' Hello', 0, 400, 0.9),
        token(' wor', 400, 800, 0.61),
        token('ld', 800, 1200, 0.82),
        token('你', 1200, 1400, 0.71),
        token('好', 1400, 1600, 0.52),
        token('[_TT_200]', 2000, 2000, 0.99)
      ]
    },
    // 防御：tokens 缺失 → 段保留、words 为空
    {
      timestamps: { from: '00:00:02,000', to: '00:00:03,500' },
      offsets: { from: 2000, to: 3500 },
      text: ' second segment'
    }
  ]
})

const EXPECTED: TranscriptDoc = {
  version: 1,
  language: 'en',
  segments: [
    {
      text: 'Hello world 你好',
      start: 0,
      end: 2,
      words: [
        { text: 'Hello', start: 0, end: 0.4, conf: 0.9 },
        { text: 'world', start: 0.4, end: 1.2, conf: 0.61 },
        { text: '你', start: 1.2, end: 1.4, conf: 0.71 },
        { text: '好', start: 1.4, end: 1.6, conf: 0.52 }
      ]
    },
    { text: 'second segment', start: 2, end: 3.5, words: [] }
  ]
}

function options(overrides: Partial<RecognitionOptions> = {}): RecognitionOptions {
  return {
    engine: 'whisper-base',
    language: 'en',
    backend: 'stt',
    diarize: false,
    timestamps: true,
    markUncertain: false,
    punctuation: false,
    normalizeText: false,
    outputs: ['json'],
    ...overrides
  }
}

describe('parseWhisperJson', () => {
  it('空格前缀分词 + CJK continuation + conf 取 min + offsets 毫秒转秒', () => {
    expect(parseWhisperJson(FIXTURE, { timestamps: true })).toEqual(EXPECTED)
  })

  it('自然句成段：单 transcription 条目（5 token / 两组词）→ 1 段，段内合并多个词', () => {
    // 移除 -ml 1 -sow 后 whisper 按自然句输出：一个条目聚合整句 token
    const natural = JSON.stringify({
      result: { language: 'en' },
      transcription: [
        {
          timestamps: { from: '00:00:00,000', to: '00:00:02,000' },
          offsets: { from: 0, to: 2000 },
          text: ' Hello world this is',
          tokens: [
            token(' Hello', 0, 400, 0.9),
            token(' wor', 400, 800, 0.8),
            token('ld', 800, 1200, 0.82),
            token(' this', 1200, 1600, 0.7),
            token(' is', 1600, 2000, 0.75)
          ]
        }
      ]
    })
    const doc = parseWhisperJson(natural, { timestamps: true })
    expect(doc.segments).toHaveLength(1)
    expect(doc.segments[0]!.text).toBe('Hello world this is')
    expect(doc.segments[0]!.words.length).toBeGreaterThanOrEqual(2)
    expect(doc.segments[0]!.words.map((word) => word.text)).toEqual([
      'Hello',
      'world',
      'this',
      'is'
    ])
  })

  it('timestamps:false → words 全空、段 start/end 保留', () => {
    const doc = parseWhisperJson(FIXTURE, { timestamps: false })
    expect(doc.segments.map((s) => s.words)).toEqual([[], []])
    expect(doc.segments.map((s) => [s.start, s.end])).toEqual([
      [0, 2],
      [2, 3.5]
    ])
  })

  it('特殊 token 不并入词文本', () => {
    const doc = parseWhisperJson(FIXTURE, { timestamps: true })
    const texts = doc.segments.flatMap((s) => s.words.map((w) => w.text))
    expect(texts.some((t) => t.includes('[') || t.includes(']'))).toBe(false)
  })

  it('offsets 缺失时回退 timestamps 字符串', () => {
    const json = JSON.stringify({
      transcription: [
        {
          timestamps: { from: '00:00:01,250', to: '00:00:02,500' },
          text: ' hi'
        }
      ]
    })
    const doc = parseWhisperJson(json, { timestamps: true })
    expect(doc.segments).toHaveLength(1)
    expect(doc.segments[0]).toMatchObject({ start: 1.25, end: 2.5, words: [] })
  })

  it('非法 JSON 抛错', () => {
    expect(() => parseWhisperJson('{oops', { timestamps: true })).toThrow(/whisper json/i)
  })

  it('缺少 transcription 数组抛错', () => {
    expect(() => parseWhisperJson('{"result":{}}', { timestamps: true })).toThrow(/whisper json/i)
  })
})

describe('createWhisperProvider (injected run)', () => {
  const ctx = () => ({ onProgress: () => undefined, signal: new AbortController().signal })

  it('id/label 与 supports 判定', () => {
    const provider = createWhisperProvider({
      binPath: 'whisper-cli.exe',
      modelPath: 'ggml-base.bin',
      tmpDir: 'unused'
    })
    expect(provider.id).toBe('whisper-base')
    expect(provider.label).toBe('Whisper Base')
    expect(provider.supports(options()).ok).toBe(true)
    expect(provider.supports(options({ engine: 'whisper-small' })).ok).toBe(true)
    expect(provider.supports(options({ engine: 'text' })).ok).toBe(false)
    expect(provider.supports(options({ engine: 'ocr' })).ok).toBe(false)
  })

  it('spawn 参数正确、读取 JSON 后删除、返回解析结果', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'aurora-whisper-unit-'))
    try {
      let captured: string[] = []
      const run: WhisperRun = async (args) => {
        captured = args
        const outBase = args[args.indexOf('-of') + 1]!
        await writeFile(`${outBase}.json`, FIXTURE, 'utf8')
        return { code: 0, stderrTail: '' }
      }
      const provider = createWhisperProvider({
        binPath: 'whisper-cli.exe',
        modelPath: 'ggml-base.bin',
        tmpDir: tmp,
        run
      })
      const doc = await provider.recognize(
        { kind: 'media', path: 'input.wav' },
        ctx(),
        { language: 'zh', timestamps: true }
      )
      expect(doc).toEqual(EXPECTED)
      expect(captured.slice(0, 3)).toEqual(['-m', 'ggml-base.bin', '-f'])
      expect(captured).toContain('-ojf')
      // 默认自然句成段（issue #8）：不再传 -ml/-sow，词级数据仅靠 -ojf token 时间戳
      expect(captured).not.toContain('-ml')
      expect(captured).not.toContain('-sow')
      expect(captured.slice(captured.indexOf('-l'))).toEqual(['-l', 'zh', '-pp', '-np'])
      const outBase = captured[captured.indexOf('-of') + 1]!
      expect(existsSync(`${outBase}.json`)).toBe(false)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('缺省 options → -l auto、words 保留', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'aurora-whisper-unit-'))
    try {
      let captured: string[] = []
      const run: WhisperRun = async (args) => {
        captured = args
        const outBase = args[args.indexOf('-of') + 1]!
        await writeFile(`${outBase}.json`, FIXTURE, 'utf8')
        return { code: 0, stderrTail: '' }
      }
      const provider = createWhisperProvider({
        binPath: 'whisper-cli.exe',
        modelPath: 'm.bin',
        tmpDir: tmp,
        run
      })
      const doc = await provider.recognize({ kind: 'media', path: 'input.wav' }, ctx())
      expect(captured[captured.indexOf('-l') + 1]).toBe('auto')
      expect(doc.segments[0]!.words).toHaveLength(4)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('options.timestamps=false → words 为空', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'aurora-whisper-unit-'))
    try {
      const run: WhisperRun = async (args) => {
        const outBase = args[args.indexOf('-of') + 1]!
        await writeFile(`${outBase}.json`, FIXTURE, 'utf8')
        return { code: 0, stderrTail: '' }
      }
      const provider = createWhisperProvider({
        binPath: 'whisper-cli.exe',
        modelPath: 'm.bin',
        tmpDir: tmp,
        run
      })
      const doc = await provider.recognize(
        { kind: 'media', path: 'input.wav' },
        ctx(),
        { language: 'en', timestamps: false }
      )
      expect(doc.segments.every((s) => s.words.length === 0)).toBe(true)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('非 media 输入直接拒绝且不 spawn', async () => {
    let called = false
    const run: WhisperRun = async () => {
      called = true
      return { code: 0, stderrTail: '' }
    }
    const provider = createWhisperProvider({
      binPath: 'whisper-cli.exe',
      modelPath: 'm.bin',
      tmpDir: 'unused',
      run
    })
    await expect(
      provider.recognize({ kind: 'text', path: 'a.txt' }, ctx())
    ).rejects.toThrow(/media/)
    expect(called).toBe(false)
  })

  it('非零退出码 → 抛错并带 stderr 尾部', async () => {
    const run: WhisperRun = async () => ({ code: 7, stderrTail: 'fail: model not found' })
    const provider = createWhisperProvider({
      binPath: 'whisper-cli.exe',
      modelPath: 'm.bin',
      tmpDir: 'unused',
      run
    })
    await expect(provider.recognize({ kind: 'media', path: 'a.wav' }, ctx())).rejects.toThrow(
      /code 7[\s\S]*model not found/
    )
  })

  it('signal 已中止 → 抛 canceled', async () => {
    const controller = new AbortController()
    controller.abort()
    const run: WhisperRun = async () => ({ code: 1, stderrTail: 'killed' })
    const provider = createWhisperProvider({
      binPath: 'whisper-cli.exe',
      modelPath: 'm.bin',
      tmpDir: 'unused',
      run
    })
    await expect(
      provider.recognize(
        { kind: 'media', path: 'a.wav' },
        { onProgress: () => undefined, signal: controller.signal }
      )
    ).rejects.toThrow('canceled')
  })
})

describe.skipIf(!runWhisperIt)('whisper-cli provider (real run)', () => {
  it(
    '识别 2s 正弦 wav：pipeline 跑通、JSON 解析、进度与清理',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'aurora-whisper-it-'))
      try {
        const wav = join(dir, 'sine.wav')
        execFileSync(
          ffmpegBin,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=440:sample_rate=16000:duration=2',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-c:a',
            'pcm_s16le',
            wav
          ],
          { stdio: 'ignore' }
        )
        const provider = createWhisperProvider({
          binPath: whisperBin,
          modelPath: whisperModel,
          tmpDir: dir
        })
        const progresses: number[] = []
        const doc = await provider.recognize(
          { kind: 'media', path: wav },
          { onProgress: (p) => progresses.push(p), signal: new AbortController().signal },
          { language: 'en', timestamps: true }
        )
        // 正弦波可能转写为空/幻觉——断言契约形状而非内容
        expect(doc.version).toBe(1)
        expect(Array.isArray(doc.segments)).toBe(true)
        expect(doc.segments.length).toBeGreaterThanOrEqual(0)
        expect(doc.language).toBe('en')
        for (const segment of doc.segments) {
          expect(segment.text.length).toBeGreaterThan(0)
          expect(segment.start).toBeLessThanOrEqual(segment.end)
          for (const word of segment.words) {
            expect(word.text.length).toBeGreaterThan(0)
            expect(word.start).toBeLessThanOrEqual(word.end)
            expect(word.conf).toBeGreaterThan(0)
          }
        }
        // 进度：真实 stderr 行 "progress = 100%" → onProgress(1)
        expect(progresses.length).toBeGreaterThanOrEqual(1)
        expect(progresses.at(-1)).toBeGreaterThan(0.9)
        // JSON 输出文件用后即删
        const files = await readdir(dir)
        expect(files.filter((f) => f.endsWith('.json'))).toEqual([])
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    180_000
  )
})
