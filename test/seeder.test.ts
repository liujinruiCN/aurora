import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { seedModels } from '../src/main/services/seeder'

let dir: string
let seedDir: string
let modelsDir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aurora-seed-'))
  seedDir = join(dir, 'models-seed')
  modelsDir = join(dir, 'userData', 'aurora', 'models')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function writeSeed(rel: string, content: string): Promise<void> {
  const path = join(seedDir, rel)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content, 'utf8')
}

async function writeDest(rel: string, content: string): Promise<void> {
  const path = join(modelsDir, rel)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content, 'utf8')
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function readText(path: string): Promise<string> {
  return readFile(path, 'utf8')
}

describe('seedModels（打包模型首次启动播种）', () => {
  it('首次播种：递归 copy-if-missing 复制文件并返回相对路径', async () => {
    await writeSeed('ggml-base.bin', 'whisper')
    await writeSeed('tessdata/eng.traineddata', 'eng')
    await writeSeed('tessdata/deep/extra.dat', 'deep')

    const result = await seedModels({ seedDir, modelsDir })

    expect(result.error).toBeUndefined()
    expect(result.seeded.sort()).toEqual(
      ['ggml-base.bin', join('tessdata', 'deep', 'extra.dat'), join('tessdata', 'eng.traineddata')].sort()
    )
    expect(await readText(join(modelsDir, 'ggml-base.bin'))).toBe('whisper')
    expect(await readText(join(modelsDir, 'tessdata', 'eng.traineddata'))).toBe('eng')
    expect(await readText(join(modelsDir, 'tessdata', 'deep', 'extra.dat'))).toBe('deep')
  })

  it('成功播种后写 marker（JSON，含 version 与文件清单）', async () => {
    await writeSeed('a.txt', 'A')

    await seedModels({ seedDir, modelsDir, markerVersion: 1 })

    const marker = JSON.parse(await readText(join(modelsDir, '.seeded-v1'))) as {
      version: number
      files: string[]
    }
    expect(marker.version).toBe(1)
    expect(marker.files).toEqual(['a.txt'])
  })

  it('目标已有文件不动：保留用户资产，只补缺失文件', async () => {
    await writeSeed('a.txt', 'seed-a')
    await writeSeed('b.txt', 'seed-b')
    await writeSeed('nested/c.txt', 'seed-c')
    await writeDest('a.txt', 'user-a')
    await writeDest('nested/c.txt', 'user-c')

    const result = await seedModels({ seedDir, modelsDir })

    expect(result.error).toBeUndefined()
    expect(result.seeded).toEqual(['b.txt'])
    expect(await readText(join(modelsDir, 'a.txt'))).toBe('user-a')
    expect(await readText(join(modelsDir, 'nested', 'c.txt'))).toBe('user-c')
    expect(await readText(join(modelsDir, 'b.txt'))).toBe('seed-b')
  })

  it('marker 幂等：已有有效 marker 时第二遍直接返回空且不复制', async () => {
    await writeSeed('a.txt', 'A')
    const first = await seedModels({ seedDir, modelsDir })
    expect(first.seeded).toEqual(['a.txt'])

    // 用户删除已播种文件后再次启动：marker 生效 → 不恢复（尊重删除）
    await rm(join(modelsDir, 'a.txt'), { force: true })
    const second = await seedModels({ seedDir, modelsDir })

    expect(second).toEqual({ seeded: [] })
    expect(await exists(join(modelsDir, 'a.txt'))).toBe(false)
  })

  it('marker 版本升级只补缺失：不覆盖既有文件，替换旧 marker', async () => {
    await writeSeed('a.txt', 'A')
    await writeSeed('b.txt', 'B')
    await seedModels({ seedDir, modelsDir, markerVersion: 1 })
    await rm(join(modelsDir, 'b.txt'), { force: true })
    await writeDest('a.txt', 'user-a')

    const bumped = await seedModels({ seedDir, modelsDir, markerVersion: 2 })

    expect(bumped.error).toBeUndefined()
    expect(bumped.seeded).toEqual(['b.txt'])
    expect(await readText(join(modelsDir, 'a.txt'))).toBe('user-a')
    expect(await exists(join(modelsDir, '.seeded-v2'))).toBe(true)
    expect(await exists(join(modelsDir, '.seeded-v1'))).toBe(false)
  })

  it('损坏 marker 视为未完成重新播种（仍只补缺失）', async () => {
    await writeSeed('a.txt', 'A')
    await writeSeed('b.txt', 'B')
    await writeDest('a.txt', 'user-a')
    await writeDest('.seeded-v1', '{not-json')

    const result = await seedModels({ seedDir, modelsDir })

    expect(result.error).toBeUndefined()
    expect(result.seeded).toEqual(['b.txt'])
    // marker 被重写为合法内容
    const marker = JSON.parse(await readText(join(modelsDir, '.seeded-v1'))) as { version: number }
    expect(marker.version).toBe(1)
  })

  it('源目录缺失：静默返回空，不写 marker', async () => {
    const result = await seedModels({ seedDir, modelsDir })

    expect(result).toEqual({ seeded: [] })
    expect(await exists(join(modelsDir, '.seeded-v1'))).toBe(false)
  })

  it('源路径是文件而非目录：静默返回空', async () => {
    await mkdir(dirname(seedDir), { recursive: true })
    await writeFile(seedDir, 'not-a-dir', 'utf8')

    const result = await seedModels({ seedDir, modelsDir })

    expect(result).toEqual({ seeded: [] })
  })

  it('.hashes.json 及其变体不播种（安装侧学习态，非种子资产）', async () => {
    await writeSeed('.hashes.json', '{"whisper-base":"abc"}')
    await writeSeed('.hashes.json.tmp', 'partial')
    await writeSeed('ggml-base.bin', 'whisper')

    const result = await seedModels({ seedDir, modelsDir })

    expect(result.seeded).toEqual(['ggml-base.bin'])
    expect(await exists(join(modelsDir, '.hashes.json'))).toBe(false)
    expect(await exists(join(modelsDir, '.hashes.json.tmp'))).toBe(false)
  })

  it('空种子目录：成功通过并写 marker（seeded 为空）', async () => {
    await mkdir(seedDir, { recursive: true })

    const result = await seedModels({ seedDir, modelsDir })

    expect(result).toEqual({ seeded: [] })
    expect(await exists(join(modelsDir, '.seeded-v1'))).toBe(true)
  })

  it('拷贝失败返回 error 字符串而不抛出（app 可继续运行）', async () => {
    await writeSeed('a.txt', 'A')
    // modelsDir 落在一个普通文件之下 → 建目录必然失败
    const blocker = join(dir, 'blocker')
    await writeFile(blocker, 'file', 'utf8')

    const result = await seedModels({ seedDir, modelsDir: join(blocker, 'models') })

    expect(typeof result.error).toBe('string')
    expect((result.error as string).length).toBeGreaterThan(0)
    expect(result.seeded).toEqual([])
  })
})
