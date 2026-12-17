import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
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
  it('包含三个模型且字段齐全、sha256 为 64 hex 或 bootstrap 哨兵', () => {
    expect(MODEL_CATALOG.map((m) => m.id)).toEqual(['whisper-base', 'vits-zh', 'vits-en'])
    for (const m of MODEL_CATALOG) {
      expect(['whisper', 'tts']).toContain(m.kind)
      expect(m.fileName.length).toBeGreaterThan(0)
      expect(m.fileName).not.toMatch(/[\\/]/)
      expect(m.urls.length).toBeGreaterThanOrEqual(1)
      for (const u of m.urls) expect(u).toMatch(/^https:\/\//)
      expect(m.sha256 === BOOTSTRAP_SHA256 || /^[0-9a-f]{64}$/.test(m.sha256)).toBe(true)
      expect(m.bytes).toBeGreaterThan(0)
    }
    expect(MODEL_CATALOG[0]?.fileName).toBe('ggml-base.bin')
  })
})

describe('createModelManager.list', () => {
  it('空目录返回 3 项 present:false 且 size/mtime 为空', async () => {
    const dir = await freshDir()
    const mm = createModelManager(dir)
    const list = await mm.list()
    expect(list).toHaveLength(3)
    for (const s of list) {
      expect(s.present).toBe(false)
      expect(s.sizeBytes).toBeNull()
      expect(s.mtimeMs).toBeNull()
      expect(s.path).toBe(join(dir, s.fileName))
    }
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
})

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
})
