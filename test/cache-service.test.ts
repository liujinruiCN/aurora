import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCacheService, dirSize } from '../src/main/services/cache'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aurora-cache-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('dirSize', () => {
  it('递归累计嵌套文件体积（字节精确）', async () => {
    await mkdir(join(root, 'a', 'b'), { recursive: true })
    await writeFile(join(root, 'a', 'one.bin'), 'x'.repeat(10))
    await writeFile(join(root, 'a', 'b', 'two.bin'), 'y'.repeat(32))

    await expect(dirSize(join(root, 'a'))).resolves.toBe(42)
  })

  it('目录不存在或为空目录均返回 0', async () => {
    await expect(dirSize(join(root, 'missing'))).resolves.toBe(0)
    await mkdir(join(root, 'empty'))
    await expect(dirSize(join(root, 'empty'))).resolves.toBe(0)
  })
})

describe('createCacheService（Plan 6 T7 / Ruling U3）', () => {
  /** 布置两子目录 + 范围外内容：whisper 临时与 cache 根散件不得计入/清理 */
  async function seed(cacheDir: string): Promise<void> {
    await mkdir(join(cacheDir, 'tts'), { recursive: true })
    await mkdir(join(cacheDir, 'recognition', 'job'), { recursive: true })
    await mkdir(join(cacheDir, 'whisper'), { recursive: true })
    await writeFile(join(cacheDir, 'tts', 'a.wav'), 'a'.repeat(100))
    await writeFile(join(cacheDir, 'recognition', 'job', 'b.wav'), 'b'.repeat(24))
    await writeFile(join(cacheDir, 'whisper', 'c.tmp'), 'c'.repeat(7))
    await writeFile(join(cacheDir, 'stray.txt'), 'd'.repeat(3))
  }

  it('stat 汇总 tts/recognition 两子目录（嵌套计入，范围外忽略）', async () => {
    const cacheDir = join(root, 'cache')
    await seed(cacheDir)
    const svc = createCacheService({ cacheDir })

    await expect(svc.stat()).resolves.toEqual({
      ttsBytes: 100,
      recognitionBytes: 24,
      totalBytes: 124
    })
  })

  it('目录缺失时 stat 全 0', async () => {
    const svc = createCacheService({ cacheDir: join(root, 'none') })

    await expect(svc.stat()).resolves.toEqual({ ttsBytes: 0, recognitionBytes: 0, totalBytes: 0 })
  })

  it('clear 删除两子目录内容并重建空目录，freedBytes = 清除前总量', async () => {
    const cacheDir = join(root, 'cache')
    await seed(cacheDir)
    const svc = createCacheService({ cacheDir })

    await expect(svc.clear()).resolves.toEqual({ freedBytes: 124 })
    // 子目录被删除后重建为空目录
    await expect(readdir(join(cacheDir, 'tts'))).resolves.toEqual([])
    await expect(readdir(join(cacheDir, 'recognition'))).resolves.toEqual([])
    // 范围外内容不受影响（Ruling U3：仅 tts|recognition）
    await expect(readdir(join(cacheDir, 'whisper'))).resolves.toEqual(['c.tmp'])
    expect((await readdir(cacheDir)).sort()).toEqual(['recognition', 'stray.txt', 'tts', 'whisper'])
    await expect(svc.stat()).resolves.toEqual({ ttsBytes: 0, recognitionBytes: 0, totalBytes: 0 })
  })

  it('缺失/空目录下 clear 安全：重建目录且 freed 为 0', async () => {
    const cacheDir = join(root, 'cache')
    const svc = createCacheService({ cacheDir })

    await expect(svc.clear()).resolves.toEqual({ freedBytes: 0 })
    await expect(readdir(join(cacheDir, 'tts'))).resolves.toEqual([])
    await expect(readdir(join(cacheDir, 'recognition'))).resolves.toEqual([])
  })
})
