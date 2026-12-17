import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { TtsProvider, TtsSynthesizeOptions, TtsResult } from '../src/shared/providers'
import { distributeWordTimings, splitTtsSegments } from '../src/shared/tts'
import { createTtsService } from '../src/main/services/tts'
import { createSapiProvider } from '../src/main/services/providers/tts-sapi'
import {
  createSherpaProvider,
  encodeWav16,
  findSherpaModelDir
} from '../src/main/services/providers/tts-sherpa'

// ------------------------------------------------------------------ helpers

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

/** 假 provider：记录调用并把 wav 写进服务指定的路径 */
interface FakeTtsProvider extends TtsProvider {
  calls: Array<{ text: string; opts: TtsSynthesizeOptions }>
}

function fakeProvider(id: 'sherpa' | 'sapi', durationMs = 4000): FakeTtsProvider {
  const calls: Array<{ text: string; opts: TtsSynthesizeOptions }> = []
  return {
    id,
    calls,
    async synthesize(text: string, opts: TtsSynthesizeOptions): Promise<TtsResult> {
      calls.push({ text, opts })
      await writeFile(opts.wavPath, 'fake-wav', 'utf8')
      return { wavPath: opts.wavPath, durationMs }
    }
  }
}

/** 假 provider：记录调用后抛指定错误（模拟 worker 失败 / 合成失败） */
function failingProvider(id: 'sherpa' | 'sapi', message: string): FakeTtsProvider {
  const calls: Array<{ text: string; opts: TtsSynthesizeOptions }> = []
  return {
    id,
    calls,
    async synthesize(text: string, opts: TtsSynthesizeOptions): Promise<TtsResult> {
      calls.push({ text, opts })
      throw new Error(message)
    }
  }
}

/** 与 tts 服务一致的 wav 缓存名：sha256(providerId\nlanguage\ntext).wav */
function ttsHash(providerId: string, language: string, text: string): string {
  return createHash('sha256').update(`${providerId}\n${language}\n${text}`, 'utf8').digest('hex')
}

/** 造一份最小的 sherpa 模型目录（激活判定只看文件存在性） */
async function makeSherpaModelDir(modelsDir: string, name = 'tts-zh'): Promise<string> {
  const dir = join(modelsDir, name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'model.onnx'), 'onnx', 'utf8')
  await writeFile(join(dir, 'tokens.txt'), 'tokens', 'utf8')
  return dir
}

// ------------------------------------------------------- distributeWordTimings

describe('distributeWordTimings', () => {
  it('CJK 逐字切分并按字数均摊时长', () => {
    const words = distributeWordTimings('你好世界', 4000)
    expect(words.map((w) => w.text)).toEqual(['你', '好', '世', '界'])
    expect(words.map((w) => [w.start, w.end])).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4]
    ])
  })

  it('拉丁按词切分，时长按字符数占比', () => {
    const words = distributeWordTimings('Hello brave world', 6000)
    expect(words.map((w) => w.text)).toEqual(['Hello', 'brave', 'world'])
    // 权重 5/5/5 → 每词 2s
    expect(words[0]).toMatchObject({ start: 0, end: 2 })
    expect(words[1]).toMatchObject({ start: 2, end: 4 })
    expect(words[2]).toMatchObject({ start: 4, end: 6 })
  })

  it('中英混排：相邻 start == 前词 end，首 0 尾 durationMs/1000', () => {
    const words = distributeWordTimings('Hi 世界', 4000)
    expect(words.map((w) => w.text)).toEqual(['Hi', '世', '界'])
    for (let i = 1; i < words.length; i++) {
      expect(words[i]!.start).toBe(words[i - 1]!.end)
    }
    expect(words[0]!.start).toBe(0)
    expect(words[words.length - 1]!.end).toBe(4)
    // 权重 2/1/1 → Hi 2s、世 1s、界 1s
    expect(words[0]).toMatchObject({ start: 0, end: 2 })
    expect(words[1]).toMatchObject({ start: 2, end: 3 })
    expect(words[2]).toMatchObject({ start: 3, end: 4 })
  })

  it('零时长：全部词时间为 0', () => {
    const words = distributeWordTimings('a b', 0)
    expect(words).toHaveLength(2)
    for (const word of words) {
      expect(word.start).toBe(0)
      expect(word.end).toBe(0)
    }
  })

  it('空文本/纯空白返回空数组', () => {
    expect(distributeWordTimings('', 3000)).toEqual([])
    expect(distributeWordTimings('  \n\t ', 3000)).toEqual([])
  })
})

// ----------------------------------------------------------- splitTtsSegments

describe('splitTtsSegments', () => {
  it('按行切分并丢弃空行', () => {
    expect(splitTtsSegments('line one\n\n  line two  \r\n')).toEqual(['line one', 'line two'])
  })

  it('超长行按句末标点/硬切分，段落不超过上限且内容完整', () => {
    const long = `${'A'.repeat(70)}。${'B'.repeat(10)}`
    const segments = splitTtsSegments(long, 60)
    expect(segments.length).toBeGreaterThan(1)
    for (const segment of segments) {
      expect([...segment].length).toBeLessThanOrEqual(60)
    }
    expect(segments.join('')).toBe(long)
  })
})

// -------------------------------------------------------------- tts service

describe('createTtsService', () => {
  it('pickProvider 语言矩阵：sherpa 激活时 zh/en/auto 均选 sherpa（Melo 中英混读，语言不参与选择）', async () => {
    const modelsDir = await tempDir('aurora-tts-models-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-tts-out-')
    const sherpa = fakeProvider('sherpa')
    const sapi = fakeProvider('sapi')
    const service = createTtsService({
      modelsDir,
      tmpDir: outDir,
      ffprobeBin: 'ffprobe.exe',
      sherpa,
      sapi
    })

    for (const language of ['zh', 'en', 'auto'] as const) {
      expect(service.pickProvider(language).id).toBe('sherpa')
    }
    // 全流程中英混排也走 sherpa（language 参数保留仅为 API 兼容）
    const result = await service.synthesize('Hello 世界', { language: 'auto' })
    expect(sherpa.calls).toHaveLength(1)
    expect(sapi.calls).toHaveLength(0)
    expect(result.wavPath.startsWith(outDir)).toBe(true)
    expect(existsSync(result.wavPath)).toBe(true)
    expect(result.durationMs).toBe(4000)
  })

  it('sherpa 未激活时 zh/en/auto 全部回退 sapi', async () => {
    const modelsDir = await tempDir('aurora-tts-models-empty-')
    const outDir = await tempDir('aurora-tts-out-')
    const sherpa = fakeProvider('sherpa')
    const sapi = fakeProvider('sapi')
    const service = createTtsService({
      modelsDir,
      tmpDir: outDir,
      ffprobeBin: 'ffprobe.exe',
      sherpa,
      sapi
    })

    for (const language of ['zh', 'en', 'auto'] as const) {
      expect(service.pickProvider(language).id).toBe('sapi')
    }
    await service.synthesize('你好', { language: 'zh' })
    expect(sapi.calls).toHaveLength(1)
    expect(sherpa.calls).toHaveLength(0)
  })

  it('两个 provider 都不可用时抛 tts unavailable', async () => {
    const modelsDir = await tempDir('aurora-tts-models-none-')
    const outDir = await tempDir('aurora-tts-out-')
    const service = createTtsService({ modelsDir, tmpDir: outDir, ffprobeBin: 'ffprobe.exe' })
    expect(() => service.pickProvider('en')).toThrow('tts unavailable')
    await expect(service.synthesize('hi', { language: 'en' })).rejects.toThrow('tts unavailable')
  })

  it('R8：Electron 运行时即使 sherpa 激活也固定选 sapi（N-API 外部缓冲限制），且不标记 degraded', async () => {
    const modelsDir = await tempDir('aurora-tts-models-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-tts-out-')
    const sherpa = fakeProvider('sherpa')
    const sapi = fakeProvider('sapi')
    const service = createTtsService({
      modelsDir,
      tmpDir: outDir,
      ffprobeBin: 'ffprobe.exe',
      sherpa,
      sapi,
      electronRuntime: true
    })

    for (const language of ['zh', 'en', 'auto'] as const) {
      expect(service.pickProvider(language).id).toBe('sapi')
    }
    const result = await service.synthesize('你好', { language: 'zh' })
    expect(result.degraded).toBeUndefined()
    expect(sapi.calls).toHaveLength(1)
    expect(sherpa.calls).toHaveLength(0)
  })

  it('多行文本按段拆分，词时间跨段单调且首尾对齐总时长', async () => {
    const modelsDir = await tempDir('aurora-tts-models-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-tts-out-')
    const service = createTtsService({
      modelsDir,
      tmpDir: outDir,
      ffprobeBin: 'ffprobe.exe',
      sherpa: fakeProvider('sherpa', 4000)
    })

    const { doc } = await service.synthesize('第一行文字\n第二行', { language: 'zh' })
    expect(doc.language).toBe('zh')
    expect(doc.segments.map((s) => s.text)).toEqual(['第一行文字', '第二行'])
    // 权重 5 / 3 → 段界 2.5s / 4s
    expect(doc.segments[0]).toMatchObject({ start: 0, end: 2.5 })
    expect(doc.segments[1]).toMatchObject({ start: 2.5, end: 4 })
    expect(doc.segments[1]!.start).toBe(doc.segments[0]!.end)

    const words = doc.segments.flatMap((segment) => segment.words)
    expect(words.length).toBe(8)
    expect(words[0]!.start).toBe(0)
    expect(words[words.length - 1]!.end).toBe(4)
    for (let i = 1; i < words.length; i++) {
      expect(words[i]!.start).toBe(words[i - 1]!.end)
    }
  })

  it('空文本拒绝合成', async () => {
    const modelsDir = await tempDir('aurora-tts-models-')
    const outDir = await tempDir('aurora-tts-out-')
    const service = createTtsService({
      modelsDir,
      tmpDir: outDir,
      ffprobeBin: 'ffprobe.exe',
      sapi: fakeProvider('sapi')
    })
    await expect(service.synthesize('   ', { language: 'en' })).rejects.toThrow('empty text')
  })

  it('sherpa worker 失败（R5）→ 本次降级 SAPI 并返回 degraded 标记', async () => {
    const modelsDir = await tempDir('aurora-tts-degrade-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-tts-degrade-out-')
    const sherpa = failingProvider('sherpa', 'sherpa-worker-failed: worker exited (1)')
    const sapi = fakeProvider('sapi', 3000)
    const service = createTtsService({
      modelsDir,
      tmpDir: outDir,
      ffprobeBin: 'ffprobe.exe',
      sherpa,
      sapi
    })

    const result = await service.synthesize('你好', { language: 'zh' })
    expect(sherpa.calls).toHaveLength(1)
    expect(sapi.calls).toHaveLength(1)
    expect(result.degraded).toBe('sapi')
    expect(result.durationMs).toBe(3000)
    // 降级后的 wav 落在 sapi 命名空间（hash 含实际 provider id）
    expect(result.wavPath).toBe(join(outDir, `${ttsHash('sapi', 'zh', '你好')}.wav`))
    expect(result.doc.segments.map((segment) => segment.text)).toEqual(['你好'])
  })

  it('sherpa 非 worker 错误不降级，直接抛出', async () => {
    const modelsDir = await tempDir('aurora-tts-nodegrade-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-tts-nodegrade-out-')
    const sherpa = failingProvider('sherpa', 'sherpa tts failed: model exploded')
    const sapi = fakeProvider('sapi')
    const service = createTtsService({
      modelsDir,
      tmpDir: outDir,
      ffprobeBin: 'ffprobe.exe',
      sherpa,
      sapi
    })

    await expect(service.synthesize('你好', { language: 'zh' })).rejects.toThrow(
      'sherpa tts failed: model exploded'
    )
    expect(sapi.calls).toHaveLength(0)
  })

  it('sherpa worker 失败且无 SAPI 时保持原错误', async () => {
    const modelsDir = await tempDir('aurora-tts-degrade-nosapi-')
    await makeSherpaModelDir(modelsDir)
    const outDir = await tempDir('aurora-tts-degrade-nosapi-out-')
    const service = createTtsService({
      modelsDir,
      tmpDir: outDir,
      ffprobeBin: 'ffprobe.exe',
      sherpa: failingProvider('sherpa', 'sherpa-worker-failed: boom')
    })
    await expect(service.synthesize('你好', { language: 'zh' })).rejects.toThrow(
      'sherpa-worker-failed: boom'
    )
  })
})

// ------------------------------------------------------------ sherpa provider

describe('sherpa provider', () => {
  it('findSherpaModelDir 仅在 onnx + tokens 同时存在时激活', async () => {
    const modelsDir = await tempDir('aurora-tts-detect-')
    expect(findSherpaModelDir(modelsDir)).toBeNull()
    const dir = join(modelsDir, 'tts-zh')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'model.onnx'), 'onnx', 'utf8')
    expect(findSherpaModelDir(modelsDir)).toBeNull()
    await writeFile(join(dir, 'tokens.txt'), 'tokens', 'utf8')
    expect(findSherpaModelDir(modelsDir)).toBe(dir)
  })

  it('模型缺失时合成报错（worker 不启动）', async () => {
    const modelsDir = await tempDir('aurora-tts-sherpa-missing-')
    const outDir = await tempDir('aurora-tts-sherpa-missing-out-')
    const workerFactory = vi.fn(() => {
      throw new Error('should not spawn')
    })
    const provider = createSherpaProvider({
      modelsDir,
      ffprobeBin: 'ffprobe.exe',
      workerFactory,
      workerPath: 'fake.mjs',
      probe: async () => 1
    })
    await expect(
      provider.synthesize('hi', { language: 'en', wavPath: join(outDir, 'x.wav') })
    ).rejects.toThrow('sherpa tts model not found')
    expect(workerFactory).not.toHaveBeenCalled()
  })
})

describe('encodeWav16', () => {
  it('RIFF/WAVE 头与 PCM 采样编码正确', () => {
    const buf = encodeWav16(new Float32Array([0, 1, -1]), 16000)
    expect(buf.length).toBe(44 + 3 * 2)
    expect(buf.readUInt32LE(4)).toBe(36 + 6)
    expect(buf.readUInt16LE(20)).toBe(1) // PCM
    expect(buf.readUInt16LE(22)).toBe(1) // mono
    expect(buf.readUInt32LE(28)).toBe(16000 * 2)
    expect(buf.readUInt16LE(32)).toBe(2)
    expect(buf.readInt16LE(44)).toBe(0)
    expect(buf.readInt16LE(46)).toBe(32767)
    expect(buf.readInt16LE(48)).toBe(-32768)
  })
})

// --------------------------------------------------- MeloTTS 真实合成（本机语音包）

/**
 * Plan 5 T3（I1 验收）：本机 resources/models/tts-zh 已有 MeloTTS zh_en 目录包时，
 * 真实 worker 分别合成中文与英文各一条，断言非空 wav 且时长 > 0。
 * 目录缺失（CI-lite）时整组跳过；时长探测在 ffprobe 缺失时回退采样数换算（仍 > 0）。
 */
const meloModelsDir = join(process.cwd(), 'resources', 'models')
const meloDir = join(meloModelsDir, 'tts-zh')
const hasMelo =
  existsSync(join(meloDir, 'tokens.txt')) &&
  existsSync(join(meloDir, 'model.onnx'))

describe.skipIf(!hasMelo)('sherpa 真实合成（MeloTTS zh_en）', () => {
  it(
    '中文「你好世界」与英文「Hello world」各产出一条非空 wav',
    async () => {
      const provider = createSherpaProvider({
        modelsDir: meloModelsDir,
        ffprobeBin: join(process.cwd(), 'resources', 'bin', 'ffprobe.exe')
      })
      const outDir = await tempDir('aurora-tts-melo-real-')
      const cases = [
        { text: '你好世界', language: 'zh' },
        { text: 'Hello world', language: 'en' }
      ] as const
      for (const { text, language } of cases) {
        const wavPath = join(outDir, `melo-${language}.wav`)
        const result = await provider.synthesize(text, { language, wavPath })
        expect(result.wavPath).toBe(wavPath)
        expect(result.durationMs).toBeGreaterThan(0)
        const buf = await readFile(wavPath)
        expect(buf.toString('ascii', 0, 4)).toBe('RIFF')
        // 44 字节头之外必须有采样数据
        expect(buf.length).toBeGreaterThan(44)
        expect(buf.readUInt32LE(40)).toBeGreaterThan(0)
        expect(buf.readUInt32LE(24)).toBeGreaterThan(8000)
      }
    },
    120000
  )
})

// ------------------------------------------------------------- SAPI（真实）

describe.skipIf(process.env['AURORA_SKIP_SAPI'] === '1' || process.platform !== 'win32')(
  'SAPI 真实合成（本机 PowerShell）',
  () => {
    it(
      '把 Hello Aurora 合成为可探测时长的 wav',
      async () => {
        const ffprobeBin = join(process.cwd(), 'resources', 'bin', 'ffprobe.exe')
        if (!existsSync(ffprobeBin)) return // 无 ffprobe 的机器跳过（CI-lite）
        const outDir = await tempDir('aurora-tts-sapi-')
        const wavPath = join(outDir, 'hello.wav')
        const provider = createSapiProvider({ ffprobeBin })
        const result = await provider.synthesize('Hello Aurora', { language: 'en', wavPath })
        expect(existsSync(wavPath)).toBe(true)
        expect(result.wavPath).toBe(wavPath)
        expect(result.durationMs).toBeGreaterThan(500)
      },
      30000
    )
  }
)
