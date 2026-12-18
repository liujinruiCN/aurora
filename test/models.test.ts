import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BOOTSTRAP_SHA256,
  MODEL_CATALOG,
  createModelManager,
  type ModelEntry
} from '../src/main/services/models'

// ---- local HTTP server（无外部网络；支持 Range 便于续传测试） ----
let server: Server
let port = 0
let payload: Buffer = Buffer.from('')
const servedRanges: string[] = []
/** 单个用例可注入的自定义响应；返回 true 表示已处理（用于 416 / Content-Range 自愈测试） */
let handlerOverride: ((req: IncomingMessage, res: ServerResponse) => boolean) | null = null

beforeAll(async () => {
  server = createServer((req, res) => {
    if (handlerOverride?.(req, res)) return
    const range = req.headers.range
    if (range) servedRanges.push(range)
    const start = range ? Number(/^bytes=(\d+)-$/.exec(range)?.[1] ?? 0) : 0
    if (payload.length === 0) {
      res.writeHead(404)
      res.end()
      return
    }
    if (start > 0) {
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'content-length': String(payload.length - start),
        'content-range': `bytes ${start}-${payload.length - 1}/${payload.length}`
      })
      res.end(payload.subarray(start))
      return
    }
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': String(payload.length)
    })
    res.end(payload)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

function testEntry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'whisper-base',
    kind: 'whisper',
    fileName: 'test-model.bin',
    urls: [`http://127.0.0.1:${port}/model.bin`],
    sha256: BOOTSTRAP_SHA256,
    bytes: payload.length,
    ...overrides
  }
}

async function freshDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'aurora-models-'))
}

function sha256Hex(buf: Buffer): string {
  // 只用于测试断言（实现侧用流式 crypto.createHash）
  return createHash('sha256').update(buf).digest('hex')
}

describe('MODEL_CATALOG', () => {
  it('包含六个模型且字段齐全、sha256 为 64 hex 或 bootstrap 哨兵', () => {
    expect(MODEL_CATALOG.map((m) => m.id)).toEqual([
      'whisper-base',
      'tts-melo',
      'sensevoice',
      'paraformer-zh',
      'diarize-seg',
      'speaker-embed'
    ])
    for (const m of MODEL_CATALOG) {
      expect(['whisper', 'tts', 'asr', 'diarize']).toContain(m.kind)
      expect(m.fileName.length).toBeGreaterThan(0)
      expect(m.fileName).not.toMatch(/[\\/]/)
      expect(m.urls.length).toBeGreaterThanOrEqual(1)
      for (const u of m.urls) expect(u).toMatch(/^https:\/\//)
      expect(m.sha256 === BOOTSTRAP_SHA256 || /^[0-9a-f]{64}$/.test(m.sha256)).toBe(true)
      expect(m.bytes).toBeGreaterThan(0)
    }
    expect(MODEL_CATALOG[0]?.fileName).toBe('ggml-base.bin')
    // Plan 5 T3：MeloTTS 中英语音包为目录型归档（解包到 tts-zh/，激活判定同目录探测）
    const melo = MODEL_CATALOG.find((m) => m.id === 'tts-melo')
    expect(melo).toMatchObject({
      kind: 'tts',
      fileName: 'model.onnx',
      dirName: 'tts-zh',
      archive: true,
      bytes: 167006755
    })
    expect(melo?.urls).toEqual([
      'https://ghproxy.net/https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-melo-tts-zh_en.tar.bz2',
      'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-melo-tts-zh_en.tar.bz2'
    ])
    // vits 单文件条目已移除（Plan 5 T3）
    expect(MODEL_CATALOG.map((m) => m.id as string)).not.toContain('vits-zh')
    expect(MODEL_CATALOG.map((m) => m.id as string)).not.toContain('vits-en')
    // T8：ASR 为多文件归档（目录型资产）；paraformer-zh 标记 R4 可选
    const asr = MODEL_CATALOG.filter((m) => m.kind === 'asr')
    expect(asr.map((m) => m.dirName)).toEqual(['sensevoice', 'paraformer-zh'])
    expect(MODEL_CATALOG.find((m) => m.id === 'paraformer-zh')?.optional).toBe(true)
    expect(MODEL_CATALOG.find((m) => m.id === 'sensevoice')?.optional).toBeUndefined()
    // Plan 6 T4：说话人分离资产（pyannote 分段归档 + CAM++ 嵌入单文件落目录）
    const seg = MODEL_CATALOG.find((m) => m.id === 'diarize-seg')
    expect(seg).toMatchObject({
      kind: 'diarize',
      fileName: 'model.onnx',
      dirName: 'diarize-seg',
      archive: true,
      bytes: 6958444
    })
    const embed = MODEL_CATALOG.find((m) => m.id === 'speaker-embed')
    expect(embed).toMatchObject({
      kind: 'diarize',
      fileName: 'model.onnx',
      dirName: 'speaker-embed',
      bytes: 28281165
    })
    expect(embed?.archive).toBeUndefined()
    expect(embed?.urls[0]).toContain('speaker-recongition-models')
    expect(embed?.urls[0]).toContain('3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx')
  })

  it('与 scripts/fetch-models.mjs 锁步：脚本 catalog = 应用 catalog + OCR 语言包', async () => {
    const script = await readFile(join(process.cwd(), 'scripts', 'fetch-models.mjs'), 'utf8')
    // CATALOG 条目均为 4 空格缩进 + `id: '...'`（其余 id 字段缩进不同）
    const ids = [...script.matchAll(/^ {4}id: '([^']+)',$/gm)].map((match) => match[1])
    expect(ids.sort()).toEqual(
      [...MODEL_CATALOG.map((m) => m.id), 'ocr-lang-eng', 'ocr-lang-chi_sim'].sort()
    )
    expect(ids).not.toContain('vits-zh')
    expect(ids).not.toContain('vits-en')
  })
})

describe('createModelManager.list', () => {
  it('空目录返回 6 项 present:false 且 size/mtime 为空', async () => {
    const dir = await freshDir()
    const mm = createModelManager(dir)
    const list = await mm.list()
    expect(list).toHaveLength(6)
    for (const s of list) {
      expect(s.present).toBe(false)
      expect(s.sizeBytes).toBeNull()
      expect(s.mtimeMs).toBeNull()
      // 归档模型 path 是目录（dirName；tts-melo 的目录为 tts-zh）；单文件带 dirName 时
      // path 是文件（speaker-embed → speaker-embed/model.onnx）
      const expectedPath =
        s.id === 'tts-melo'
          ? join(dir, 'tts-zh')
          : s.id === 'sensevoice' || s.id === 'paraformer-zh' || s.id === 'diarize-seg'
            ? join(dir, s.id)
            : s.id === 'speaker-embed'
              ? join(dir, 'speaker-embed', 'model.onnx')
              : join(dir, s.fileName)
      expect(s.path).toBe(expectedPath)
    }
    await rm(dir, { recursive: true, force: true })
  })

  it('diarize 目录按 *.onnx 激活（无 tokens.txt 要求）：分段/嵌入各自探测', async () => {
    const dir = await freshDir()
    mkdirSync(join(dir, 'diarize-seg'), { recursive: true })
    mkdirSync(join(dir, 'speaker-embed'), { recursive: true })
    writeFileSync(join(dir, 'diarize-seg', 'model.onnx'), 'seg')
    writeFileSync(join(dir, 'speaker-embed', 'model.onnx'), 'emb')
    const list = await createModelManager(dir).list()
    expect(list.find((s) => s.id === 'diarize-seg')).toMatchObject({
      present: true,
      kind: 'diarize',
      path: join(dir, 'diarize-seg'),
      sizeBytes: 3
    })
    expect(list.find((s) => s.id === 'speaker-embed')).toMatchObject({
      present: true,
      kind: 'diarize',
      path: join(dir, 'speaker-embed', 'model.onnx'),
      sizeBytes: 3
    })
    // 嵌入是单文件：文件删除后立即不激活
    await rm(join(dir, 'speaker-embed', 'model.onnx'))
    const again = (await createModelManager(dir).list()).find((s) => s.id === 'speaker-embed')
    expect(again?.present).toBe(false)
    await rm(dir, { recursive: true, force: true })
  })

  it('tts-melo 映射 tts-zh 目录：*.onnx + tokens.txt 齐备才 present', async () => {
    const dir = await freshDir()
    const ttsDir = join(dir, 'tts-zh')
    mkdirSync(ttsDir, { recursive: true })
    writeFileSync(join(ttsDir, 'model.onnx'), 'onnx-bytes')
    const before = (await createModelManager(dir).list()).find((s) => s.id === 'tts-melo')
    expect(before).toMatchObject({ present: false, path: ttsDir })

    writeFileSync(join(ttsDir, 'tokens.txt'), 'tok')
    const after = (await createModelManager(dir).list()).find((s) => s.id === 'tts-melo')
    expect(after).toMatchObject({ present: true, path: ttsDir, sizeBytes: 10 + 3 })
    await rm(dir, { recursive: true, force: true })
  })

  it('文件存在时返回 size 与 mtime', async () => {
    const dir = await freshDir()
    writeFileSync(join(dir, 'ggml-base.bin'), 'abc')
    const [s] = await createModelManager(dir).list()
    expect(s?.present).toBe(true)
    expect(s?.sizeBytes).toBe(3)
    expect(s?.mtimeMs).toEqual(expect.any(Number))
    await rm(dir, { recursive: true, force: true })
  })

  it('归档模型按目录激活判定：*.onnx + tokens.txt 齐备才 present，size 为顶层文件总和', async () => {
    const dir = await freshDir()
    const sv = join(dir, 'sensevoice')
    mkdirSync(sv, { recursive: true })
    writeFileSync(join(sv, 'model.int8.onnx'), 'onnx-bytes')
    writeFileSync(join(sv, 'tokens.txt'), 'tok')
    writeFileSync(join(sv, 'README.md'), 'readme')
    const list = await createModelManager(dir).list()
    const status = list.find((s) => s.id === 'sensevoice')
    expect(status).toMatchObject({ present: true, sizeBytes: 10 + 3 + 6, path: sv })
    // 缺 tokens.txt → 未激活
    await rm(join(dir, 'sensevoice', 'tokens.txt'))
    const again = (await createModelManager(dir).list()).find((s) => s.id === 'sensevoice')
    expect(again?.present).toBe(false)
    await rm(dir, { recursive: true, force: true })
  })
})

describe('createModelManager.remove', () => {
  it('对不存在的模型不抛错', async () => {
    const dir = await freshDir()
    await expect(createModelManager(dir).remove('whisper-base')).resolves.toBeUndefined()
    await rm(dir, { recursive: true, force: true })
  })

  it('删除已存在的模型文件', async () => {
    const dir = await freshDir()
    writeFileSync(join(dir, 'ggml-base.bin'), 'abc')
    await createModelManager(dir).remove('whisper-base')
    expect(existsSync(join(dir, 'ggml-base.bin'))).toBe(false)
    await rm(dir, { recursive: true, force: true })
  })

  it('归档模型：删除目录与归档/残包残留', async () => {
    const dir = await freshDir()
    const sv = join(dir, 'sensevoice')
    mkdirSync(sv, { recursive: true })
    writeFileSync(join(sv, 'model.onnx'), 'x')
    writeFileSync(join(sv, 'tokens.txt'), 't')
    writeFileSync(join(dir, 'sensevoice.tar.bz2'), 'leftover')
    writeFileSync(join(dir, 'sensevoice.tar.bz2.part'), 'partial')
    await createModelManager(dir).remove('sensevoice')
    expect(existsSync(sv)).toBe(false)
    expect(existsSync(join(dir, 'sensevoice.tar.bz2'))).toBe(false)
    expect(existsSync(join(dir, 'sensevoice.tar.bz2.part'))).toBe(false)
    await rm(dir, { recursive: true, force: true })
  })
})

/** 系统 tar 可用性（GNU tar / bsdtar 均支持 -cjf；CI 无 tar 时归档下载用例跳过） */
const hasTar = (() => {
  try {
    execFileSync('tar', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

/** 构造 tar.bz2 夹具：parent/<topDir>/* → archive（顶层目录名用于验证 --strip-components） */
async function buildTarFixture(): Promise<{ archive: Buffer; parent: string }> {
  const parent = await freshDir()
  const top = join(parent, 'sherpa-onnx-sense-voice-demo')
  mkdirSync(top, { recursive: true })
  writeFileSync(join(top, 'model.onnx'), 'onnx-model-bytes')
  writeFileSync(join(top, 'tokens.txt'), 'tok')
  const archivePath = join(parent, 'fixture.tar.bz2')
  // Windows 下绝对路径含盘符，GNU tar 会误判为远程主机 → 以 parent 为 cwd + 相对文件名
  execFileSync('tar', ['-cjf', 'fixture.tar.bz2', 'sherpa-onnx-sense-voice-demo'], {
    cwd: parent
  })
  return { archive: await readFile(archivePath), parent }
}

describe('createModelManager.download', () => {
  it('bootstrap 哨兵：下载后学习实际 sha256 并落盘 .hashes.json，原子 rename', async () => {
    payload = Buffer.from('hello whisper model payload')
    const dir = await freshDir()
    const mm = createModelManager(dir, { catalog: [testEntry({ bytes: payload.length })] })
    const progress: number[] = []
    await mm.download('whisper-base', (p) => progress.push(p.received))

    const file = join(dir, 'test-model.bin')
    expect(existsSync(file)).toBe(true)
    expect((await readFile(file)).toString()).toBe(payload.toString())
    expect(existsSync(`${file}.part`)).toBe(false)

    const hashes = JSON.parse(await readFile(join(dir, '.hashes.json'), 'utf8')) as Record<
      string,
      string
    >
    expect(hashes['whisper-base']).toBe(sha256Hex(payload))
    expect(progress.at(-1)).toBe(payload.length)
    await rm(dir, { recursive: true, force: true })
  })

  it('已学习的 hash 被再次下载时校验（内容不符则拒绝）', async () => {
    payload = Buffer.from('version-one')
    const dir = await freshDir()
    const mm = createModelManager(dir, { catalog: [testEntry({ bytes: payload.length })] })
    await mm.download('whisper-base')
    const file = join(dir, 'test-model.bin')

    payload = Buffer.from('version-two-different')
    await rm(file, { force: true })
    await expect(mm.download('whisper-base')).rejects.toThrow(/sha256/i)
    expect(existsSync(file)).toBe(false)
    await rm(dir, { recursive: true, force: true })
  })

  it('已知 sha256 不匹配时拒绝且不留最终文件', async () => {
    payload = Buffer.from('known hash payload')
    const dir = await freshDir()
    const entry = testEntry({ sha256: 'f'.repeat(64), bytes: payload.length })
    await expect(
      createModelManager(dir, { catalog: [entry] }).download('whisper-base')
    ).rejects.toThrow(/sha256/i)
    expect(existsSync(join(dir, 'test-model.bin'))).toBe(false)
    await rm(dir, { recursive: true, force: true })
  })

  it('已有 .part 时用 Range 续传', async () => {
    payload = Buffer.from('0123456789abcdef')
    const dir = await freshDir()
    const file = join(dir, 'test-model.bin')
    writeFileSync(`${file}.part`, payload.subarray(0, 6))
    servedRanges.length = 0

    await createModelManager(dir, { catalog: [testEntry({ bytes: payload.length })] }).download(
      'whisper-base'
    )
    expect(servedRanges).toContain('bytes=6-')
    expect((await readFile(file)).toString()).toBe(payload.toString())
    await rm(dir, { recursive: true, force: true })
  })

  it('单文件带 dirName（speaker-embed）：下载落盘 <dir>/<fileName>，remove 清理', async () => {
    payload = Buffer.from('embedding-onnx-bytes')
    const dir = await freshDir()
    const entry = testEntry({
      id: 'speaker-embed',
      kind: 'diarize',
      fileName: 'model.onnx',
      dirName: 'speaker-embed',
      bytes: payload.length
    })
    const mm = createModelManager(dir, { catalog: [entry] })
    await mm.download('speaker-embed')
    const target = join(dir, 'speaker-embed', 'model.onnx')
    expect((await readFile(target)).toString()).toBe(payload.toString())
    expect(existsSync(join(dir, 'model.onnx'))).toBe(false)
    const status = (await mm.list()).find((s) => s.id === 'speaker-embed')
    expect(status).toMatchObject({ present: true, path: target, kind: 'diarize' })

    await mm.remove('speaker-embed')
    expect(existsSync(target)).toBe(false)
    await rm(dir, { recursive: true, force: true })
  })

  it.skipIf(!hasTar)(
    'diarize-seg 归档：无 tokens.txt 也激活（*.onnx 即就绪）',
    async () => {
      const fixture = await buildTarFixture()
      payload = fixture.archive
      const dir = await freshDir()
      const entry = testEntry({
        id: 'diarize-seg',
        kind: 'diarize',
        archive: true,
        fileName: 'model.onnx',
        dirName: 'diarize-seg',
        bytes: payload.length
      })
      await createModelManager(dir, { catalog: [entry] }).download('diarize-seg')
      const target = join(dir, 'diarize-seg')
      // 夹具含 tokens.txt 也无妨；关键是无 tokens 时 diarize 口径仍激活
      await rm(join(target, 'tokens.txt'))
      const status = (await createModelManager(dir, { catalog: [entry] }).list()).find(
        (s) => s.id === 'diarize-seg'
      )
      expect(status).toMatchObject({ present: true, path: target, kind: 'diarize' })
      await rm(dir, { recursive: true, force: true })
      await rm(fixture.parent, { recursive: true, force: true })
    }
  )

  it('Range 请求得到 416 时删除 .part 并同源整包重下（无 Range），学习 hash', async () => {
    payload = Buffer.from('heal-416-payload')
    const dir = await freshDir()
    const file = join(dir, 'test-model.bin')
    writeFileSync(`${file}.part`, Buffer.from('stale')) // 残包 → 客户端会带 Range，触发 416
    const seen: string[] = []
    handlerOverride = (req, res) => {
      const range = req.headers.range
      seen.push(range ?? 'none')
      if (range) {
        res.writeHead(416, { 'content-range': `bytes */${payload.length}` })
        res.end()
        return true
      }
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(payload.length)
      })
      res.end(payload)
      return true
    }
    try {
      await createModelManager(dir, { catalog: [testEntry({ bytes: payload.length })] }).download(
        'whisper-base'
      )
    } finally {
      handlerOverride = null
    }
    // 第一次带 Range（416）→ 删除 .part 后同一源无 Range 整包重下
    expect(seen).toEqual(['bytes=5-', 'none'])
    expect((await readFile(file)).toString()).toBe(payload.toString())
    expect(existsSync(`${file}.part`)).toBe(false)
    const hashes = JSON.parse(await readFile(join(dir, '.hashes.json'), 'utf8')) as Record<
      string,
      string
    >
    expect(hashes['whisper-base']).toBe(sha256Hex(payload))
    await rm(dir, { recursive: true, force: true })
  })

  it('206 的 Content-Range 起点与 .part 不符时删除 .part 并整包重下（无 Range）', async () => {
    payload = Buffer.from('heal-content-range-payload')
    const dir = await freshDir()
    const file = join(dir, 'test-model.bin')
    writeFileSync(`${file}.part`, payload) // 残包已满长 → 客户端带 Range
    const seen: string[] = []
    handlerOverride = (req, res) => {
      const range = req.headers.range
      seen.push(range ?? 'none')
      if (range) {
        // 声称从字节 0 开始（与本地 .part 长度不符），客户端不得直接追加
        res.writeHead(206, {
          'content-type': 'application/octet-stream',
          'content-length': String(payload.length),
          'content-range': `bytes 0-${payload.length - 1}/${payload.length}`
        })
        res.end(payload)
        return true
      }
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(payload.length)
      })
      res.end(payload)
      return true
    }
    try {
      await createModelManager(dir, { catalog: [testEntry({ bytes: payload.length })] }).download(
        'whisper-base'
      )
    } finally {
      handlerOverride = null
    }
    expect(seen).toEqual([`bytes=${payload.length}-`, 'none'])
    expect((await readFile(file)).toString()).toBe(payload.toString())
    expect(existsSync(`${file}.part`)).toBe(false)
    await rm(dir, { recursive: true, force: true })
  })

  it.skipIf(!hasTar)(
    '归档模型（dirName）：tar.bz2 下载 → strip 解包到目标目录、删除归档、学习 hash',
    async () => {
      const fixture = await buildTarFixture()
      payload = fixture.archive
      const dir = await freshDir()
      const entry = testEntry({
        id: 'sensevoice',
        kind: 'asr',
        archive: true,
        fileName: 'model.onnx',
        dirName: 'asr-fixture',
        bytes: payload.length
      })
      const progress: number[] = []
      await createModelManager(dir, { catalog: [entry] }).download('sensevoice', (p) =>
        progress.push(p.received)
      )

      // --strip-components=1：顶层长目录名被剥离，文件直接落在 dirName 下
      const target = join(dir, 'asr-fixture')
      expect((await readFile(join(target, 'model.onnx'))).toString()).toBe('onnx-model-bytes')
      expect(existsSync(join(target, 'tokens.txt'))).toBe(true)
      expect(existsSync(join(target, 'sherpa-onnx-sense-voice-demo'))).toBe(false)
      // 归档解包后删除；staging 清理；hash 学习值为归档 hash
      expect(existsSync(join(dir, 'sensevoice.tar.bz2'))).toBe(false)
      expect(existsSync(join(dir, '.staging-sensevoice'))).toBe(false)
      const hashes = JSON.parse(await readFile(join(dir, '.hashes.json'), 'utf8')) as Record<
        string,
        string
      >
      expect(hashes['sensevoice']).toBe(sha256Hex(payload))
      expect(progress.at(-1)).toBe(payload.length)

      // 目录已激活 → 再次 download 为 no-op（不再走网络）
      const seenBefore = servedRanges.length
      await createModelManager(dir, { catalog: [entry] }).download('sensevoice')
      expect(servedRanges.length).toBe(seenBefore)

      await rm(dir, { recursive: true, force: true })
      await rm(fixture.parent, { recursive: true, force: true })
    }
  )
  it.skipIf(!hasTar)(
    'tts-melo 归档解包映射到 tts-zh/（archiveDir 目标按条目配置，非 id 同名）',
    async () => {
      const fixture = await buildTarFixture()
      payload = fixture.archive
      const dir = await freshDir()
      const entry = testEntry({
        id: 'tts-melo',
        kind: 'tts',
        archive: true,
        fileName: 'model.onnx',
        dirName: 'tts-zh',
        bytes: payload.length
      })
      await createModelManager(dir, { catalog: [entry] }).download('tts-melo')

      const target = join(dir, 'tts-zh')
      expect((await readFile(join(target, 'model.onnx'))).toString()).toBe('onnx-model-bytes')
      expect(existsSync(join(target, 'tokens.txt'))).toBe(true)
      expect(existsSync(join(dir, 'tts-melo'))).toBe(false)
      expect(existsSync(join(dir, 'tts-melo.tar.bz2'))).toBe(false)

      const status = (await createModelManager(dir, { catalog: [entry] }).list()).find(
        (s) => s.id === 'tts-melo'
      )
      expect(status).toMatchObject({ present: true, path: target, kind: 'tts' })

      await rm(dir, { recursive: true, force: true })
      await rm(fixture.parent, { recursive: true, force: true })
    }
  )

  it.skipIf(!hasTar)(
    '归档下载：解包失败不学习 hash 且保留归档供重试，修正内容后重下成功',
    async () => {
      const fixture = await buildTarFixture()
      payload = Buffer.from('this is definitely not a tar.bz2 archive')
      const dir = await freshDir()
      const entry = testEntry({
        id: 'sensevoice',
        kind: 'asr',
        archive: true,
        fileName: 'model.onnx',
        dirName: 'asr-fixture',
        bytes: payload.length
      })
      const mm = createModelManager(dir, { catalog: [entry] })

      // 坏内容：解包失败 → 拒绝；不得学习 hash（否则后续正确归档会被 sha 拒绝）
      await expect(mm.download('sensevoice')).rejects.toThrow(/tar extraction/)
      expect(existsSync(join(dir, '.hashes.json'))).toBe(false)
      // 失败保留归档（供重试），目标目录未建立
      expect(existsSync(join(dir, 'sensevoice.tar.bz2'))).toBe(true)
      expect(existsSync(join(dir, 'asr-fixture'))).toBe(false)

      // 修正内容后重下成功：解包、学习归档 hash、删除归档
      payload = fixture.archive
      await createModelManager(dir, { catalog: [entry] }).download('sensevoice')
      const target = join(dir, 'asr-fixture')
      expect((await readFile(join(target, 'model.onnx'))).toString()).toBe('onnx-model-bytes')
      expect(existsSync(join(dir, 'sensevoice.tar.bz2'))).toBe(false)
      const hashes = JSON.parse(await readFile(join(dir, '.hashes.json'), 'utf8')) as Record<
        string,
        string
      >
      expect(hashes['sensevoice']).toBe(sha256Hex(fixture.archive))

      await rm(dir, { recursive: true, force: true })
      await rm(fixture.parent, { recursive: true, force: true })
    }
  )
})

describe('createModelManager.importLocal', () => {
  it('导入本地文件时学习哨兵 hash，随后导入不同内容被拒绝', async () => {
    const dir = await freshDir()
    const src = join(dir, 'src.bin')
    const content = Buffer.from('local model content')
    writeFileSync(src, content)

    const mm = createModelManager(dir, { catalog: [testEntry({ bytes: content.length })] })
    await mm.importLocal('whisper-base', src)
    expect((await readFile(join(dir, 'test-model.bin'))).toString()).toBe(content.toString())
    const hashes = JSON.parse(await readFile(join(dir, '.hashes.json'), 'utf8')) as Record<
      string,
      string
    >
    expect(hashes['whisper-base']).toBe(sha256Hex(content))

    writeFileSync(src, 'tampered')
    await expect(mm.importLocal('whisper-base', src)).rejects.toThrow(/sha256/i)
    expect((await stat(join(dir, 'test-model.bin'))).size).toBe(content.length)
    await rm(dir, { recursive: true, force: true })
  })

  it('目录不存在时自动创建', async () => {
    const base = await freshDir()
    const dir = join(base, 'nested', 'models')
    const src = join(base, 'src.bin')
    mkdirSync(base, { recursive: true })
    writeFileSync(src, 'x')
    await createModelManager(dir, {
      catalog: [testEntry({ bytes: 1 })]
    }).importLocal('whisper-base', src)
    expect(existsSync(join(dir, 'test-model.bin'))).toBe(true)
    await rm(base, { recursive: true, force: true })
  })

  it.skipIf(!hasTar)(
    '归档导入先解包校验后学习：坏内容导入拒绝且不污染 hash，随后正确导入成功',
    async () => {
      const fixture = await buildTarFixture()
      const dir = await freshDir()
      const entry = testEntry({
        id: 'sensevoice',
        kind: 'asr',
        archive: true,
        fileName: 'model.onnx',
        dirName: 'asr-fixture',
        bytes: fixture.archive.length
      })
      const mm = createModelManager(dir, { catalog: [entry] })

      // 1) 错误内容（非 tar.bz2）：解包失败 → 拒绝；此时绝不能学习 hash
      //    （旧实现在解包前学习，会把坏内容 hash 写入 .hashes.json，后续正确导入被 sha 拒绝）
      const bad = join(dir, 'bad.tar.bz2')
      writeFileSync(bad, 'not an archive')
      await expect(mm.importLocal('sensevoice', bad)).rejects.toThrow(/tar extraction/)
      expect(existsSync(join(dir, '.hashes.json'))).toBe(false)
      // 失败保留归档副本供重试
      expect(existsSync(join(dir, 'sensevoice.tar.bz2'))).toBe(true)
      expect(existsSync(join(dir, 'asr-fixture'))).toBe(false)

      // 2) 正确归档导入成功（未学习 → 无 sha 前置拒绝），学习归档 hash
      const good = join(fixture.parent, 'fixture.tar.bz2')
      await mm.importLocal('sensevoice', good)
      const target = join(dir, 'asr-fixture')
      expect((await readFile(join(target, 'model.onnx'))).toString()).toBe('onnx-model-bytes')
      expect(existsSync(join(target, 'tokens.txt'))).toBe(true)
      expect(existsSync(join(dir, 'sensevoice.tar.bz2'))).toBe(false)
      const hashes = JSON.parse(await readFile(join(dir, '.hashes.json'), 'utf8')) as Record<
        string,
        string
      >
      expect(hashes['sensevoice']).toBe(sha256Hex(fixture.archive))

      await rm(dir, { recursive: true, force: true })
      await rm(fixture.parent, { recursive: true, force: true })
    }
  )
})
