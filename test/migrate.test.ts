import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrateDirectory, resolveStorageDirs } from '../src/main/services/migrate'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aurora-migrate-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('migrateDirectory（Plan 6 T6）', () => {
  it('递归复制目录树并返回复制的文件数（源目录保留）', async () => {
    const src = join(root, 'models')
    const dst = join(root, 'new-models')
    await mkdir(join(src, 'nested', 'deep'), { recursive: true })
    await writeFile(join(src, 'a.bin'), 'a')
    await writeFile(join(src, 'nested', 'b.bin'), 'b')
    await writeFile(join(src, 'nested', 'deep', 'c.txt'), 'c')

    await expect(migrateDirectory(src, dst)).resolves.toBe(3)
    expect(await readFile(join(dst, 'a.bin'), 'utf8')).toBe('a')
    expect(await readFile(join(dst, 'nested', 'b.bin'), 'utf8')).toBe('b')
    expect(await readFile(join(dst, 'nested', 'deep', 'c.txt'), 'utf8')).toBe('c')
    // 复制而非移动：源目录原样保留
    expect((await readdir(src)).sort()).toEqual(['a.bin', 'nested'])
  })

  it('目标目录已存在且有内容时拒绝，且不覆盖现有文件', async () => {
    const src = join(root, 'models')
    const dst = join(root, 'occupied')
    await mkdir(src, { recursive: true })
    await writeFile(join(src, 'a.bin'), 'a')
    await mkdir(dst, { recursive: true })
    await writeFile(join(dst, 'keep.txt'), 'keep')

    await expect(migrateDirectory(src, dst)).rejects.toThrow('target directory must be empty')
    expect(await readFile(join(dst, 'keep.txt'), 'utf8')).toBe('keep')
    expect(await readdir(dst)).toEqual(['keep.txt'])
  })

  it('目标为空目录时允许（内容并入该目录）', async () => {
    const src = join(root, 'exports')
    const dst = join(root, 'empty-target')
    await mkdir(src, { recursive: true })
    await writeFile(join(src, 'out.srt'), 'sub')
    await mkdir(dst, { recursive: true })

    await expect(migrateDirectory(src, dst)).resolves.toBe(1)
    expect(await readFile(join(dst, 'out.srt'), 'utf8')).toBe('sub')
  })

  it('目标与当前目录相同（含尾分隔符差异）时拒绝', async () => {
    const src = join(root, 'models')
    await mkdir(src, { recursive: true })
    await writeFile(join(src, 'a.bin'), 'a')

    await expect(migrateDirectory(src, src)).rejects.toThrow(
      'target directory must differ from current directory'
    )
    await expect(migrateDirectory(src, `${src}/`)).rejects.toThrow(
      'target directory must differ from current directory'
    )
  })

  it('目标位于当前目录内部时拒绝（防止递归自复制）', async () => {
    const src = join(root, 'models')
    await mkdir(src, { recursive: true })
    await expect(migrateDirectory(src, join(src, 'inner'))).rejects.toThrow(
      'target directory cannot be inside current directory'
    )
  })

  it('目标路径是文件时拒绝', async () => {
    const src = join(root, 'models')
    await mkdir(src, { recursive: true })
    const fileTarget = join(root, 'plain.txt')
    await writeFile(fileTarget, 'x')

    await expect(migrateDirectory(src, fileTarget)).rejects.toThrow(
      'target must be a directory'
    )
  })

  it('源目录不存在时创建空目标目录并返回 0', async () => {
    const src = join(root, 'missing-models')
    const dst = join(root, 'fresh-target')

    await expect(migrateDirectory(src, dst)).resolves.toBe(0)
    expect(await readdir(dst)).toEqual([])
  })

  it('复制失败时删除本次创建/验证为空的目标目录；重试同一路径用全新副本成功', async () => {
    const src = join(root, 'models')
    const dst = join(root, 'retry-target')
    await mkdir(src, { recursive: true })
    await writeFile(join(src, 'a.bin'), 'a')

    // 注入失败的 fs.cp：目录创建后复制抛错
    await expect(
      migrateDirectory(src, dst, {
        cp: async () => {
          throw new Error('cp boom')
        }
      })
    ).rejects.toThrow('cp boom')
    // 失败后目标目录被尽力清理（否则半成品目录会让重试报「must be empty」）
    await expect(readdir(dst)).rejects.toThrow()

    // 同一路径重试：目标已不存在，重新完整复制成功
    await expect(migrateDirectory(src, dst)).resolves.toBe(1)
    expect(await readFile(join(dst, 'a.bin'), 'utf8')).toBe('a')
  })
})

describe('resolveStorageDirs（启动解析 settings 覆盖）', () => {
  const defaults = { modelsDir: 'D:/aurora/models', exportsDir: 'D:/aurora/exports' }

  it('settings 中的目录覆盖默认值', () => {
    expect(
      resolveStorageDirs({ modelsDir: 'E:/my-models', exportsDir: 'E:/my-exports' }, defaults)
    ).toEqual({ modelsDir: 'E:/my-models', exportsDir: 'E:/my-exports' })
  })

  it('null/空串/非字符串回退默认目录', () => {
    expect(resolveStorageDirs({ modelsDir: null, exportsDir: '' }, defaults)).toEqual(defaults)
    expect(
      resolveStorageDirs({ modelsDir: 42, exportsDir: undefined } as never, defaults)
    ).toEqual(defaults)
  })

  it('storage 缺失（损坏 settings）时整体回退默认目录', () => {
    expect(resolveStorageDirs(null, defaults)).toEqual(defaults)
    expect(resolveStorageDirs(undefined, defaults)).toEqual(defaults)
  })
})
