import { cp as fsCp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrateDataRoot, migrateDirectory, resolveStorageDirs } from '../src/main/services/migrate'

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

describe('migrateDataRoot（Plan 7 T2 / Rulings V1+V2）', () => {
  /** 典型数据根：settings.json + models(嵌套) + library + exports（5 个文件） */
  async function seedDataRoot(dir: string): Promise<void> {
    await mkdir(join(dir, 'models', 'tts-zh'), { recursive: true })
    await mkdir(join(dir, 'library'), { recursive: true })
    await mkdir(join(dir, 'exports'), { recursive: true })
    await writeFile(join(dir, 'settings.json'), '{"theme":"dark"}')
    await writeFile(join(dir, 'models', 'ggml-base.bin'), 'model')
    await writeFile(join(dir, 'models', 'tts-zh', 'model.onnx'), 'tts')
    await writeFile(join(dir, 'library', 'index.json'), '[]')
    await writeFile(join(dir, 'exports', 'out.srt'), 'sub')
  }

  /** 旧版缓存 <userData>/cache：tts + recognition 两子目录（2 个文件） */
  async function seedLegacyCache(dir: string): Promise<void> {
    await mkdir(join(dir, 'tts'), { recursive: true })
    await mkdir(join(dir, 'recognition'), { recursive: true })
    await writeFile(join(dir, 'tts', 'a.wav'), 'wav')
    await writeFile(join(dir, 'recognition', 'b.bin'), 'bin')
  }

  it('复制整个数据根（含嵌套目录）并返回文件数；源保留（复制而非移动）', async () => {
    const current = join(root, 'aurora')
    const target = join(root, 'new-root')
    await seedDataRoot(current)

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: join(root, 'no-cache'), target })
    ).resolves.toEqual({ filesCopied: 5 })
    expect(await readFile(join(target, 'settings.json'), 'utf8')).toBe('{"theme":"dark"}')
    expect(await readFile(join(target, 'models', 'ggml-base.bin'), 'utf8')).toBe('model')
    expect(await readFile(join(target, 'models', 'tts-zh', 'model.onnx'), 'utf8')).toBe('tts')
    expect(await readFile(join(target, 'library', 'index.json'), 'utf8')).toBe('[]')
    expect(await readFile(join(target, 'exports', 'out.srt'), 'utf8')).toBe('sub')
    // 复制而非移动：源目录原样保留
    expect(await readFile(join(current, 'settings.json'), 'utf8')).toBe('{"theme":"dark"}')
    expect((await readdir(current)).sort()).toEqual([
      'exports',
      'library',
      'models',
      'settings.json'
    ])
  })

  it('旧 <userData>/cache 并入 target/cache（缺失时创建），文件数含并入部分', async () => {
    const current = join(root, 'aurora')
    const legacy = join(root, 'userData', 'cache')
    const target = join(root, 'new-root')
    await seedDataRoot(current)
    await seedLegacyCache(legacy)

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: legacy, target })
    ).resolves.toEqual({ filesCopied: 7 })
    expect(await readFile(join(target, 'cache', 'tts', 'a.wav'), 'utf8')).toBe('wav')
    expect(await readFile(join(target, 'cache', 'recognition', 'b.bin'), 'utf8')).toBe('bin')
    // 旧缓存目录不删除（确认无误后由用户手动清理）
    expect((await readdir(legacy)).sort()).toEqual(['recognition', 'tts'])
  })

  it('target/cache 为空目录时同样并入旧 cache（根内空 cache 不阻止并入）', async () => {
    const current = join(root, 'aurora')
    const legacy = join(root, 'userData', 'cache')
    const target = join(root, 'new-root')
    await seedDataRoot(current)
    await mkdir(join(current, 'cache'), { recursive: true })
    await seedLegacyCache(legacy)

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: legacy, target })
    ).resolves.toEqual({ filesCopied: 7 })
    expect(await readFile(join(target, 'cache', 'tts', 'a.wav'), 'utf8')).toBe('wav')
  })

  it('根 cache 已有内容时以复制内容为准（V1），旧 cache 跳过', async () => {
    const current = join(root, 'aurora')
    const legacy = join(root, 'userData', 'cache')
    const target = join(root, 'new-root')
    await seedDataRoot(current)
    await mkdir(join(current, 'cache', 'tts'), { recursive: true })
    await writeFile(join(current, 'cache', 'tts', 'root.wav'), 'root-wav')
    await seedLegacyCache(legacy)

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: legacy, target })
    ).resolves.toEqual({ filesCopied: 6 })
    expect(await readFile(join(target, 'cache', 'tts', 'root.wav'), 'utf8')).toBe('root-wav')
    expect(await readdir(join(target, 'cache'))).toEqual(['tts'])
    expect((await readdir(join(target, 'cache', 'tts'))).sort()).toEqual(['root.wav'])
  })

  it('目标为空目录时允许（内容并入该目录）', async () => {
    const current = join(root, 'aurora')
    const target = join(root, 'empty-root')
    await seedDataRoot(current)
    await mkdir(target, { recursive: true })

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: join(root, 'no-cache'), target })
    ).resolves.toEqual({ filesCopied: 5 })
    expect(await readFile(join(target, 'settings.json'), 'utf8')).toBe('{"theme":"dark"}')
  })

  it('目标已存在且有内容时拒绝，不覆盖现有文件', async () => {
    const current = join(root, 'aurora')
    const target = join(root, 'occupied-root')
    await seedDataRoot(current)
    await mkdir(target, { recursive: true })
    await writeFile(join(target, 'keep.txt'), 'keep')

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: join(root, 'no-cache'), target })
    ).rejects.toThrow('target directory must be empty')
    expect(await readdir(target)).toEqual(['keep.txt'])
  })

  it('目标路径是文件时拒绝', async () => {
    const current = join(root, 'aurora')
    await seedDataRoot(current)
    const fileTarget = join(root, 'plain.txt')
    await writeFile(fileTarget, 'x')

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: join(root, 'no-cache'), target: fileTarget })
    ).rejects.toThrow('target must be a directory')
  })

  it('target 与当前根相同 / target 位于当前根内部时拒绝', async () => {
    const current = join(root, 'aurora')
    await seedDataRoot(current)

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: join(root, 'no-cache'), target: current })
    ).rejects.toThrow('target directory must differ from current directory')
    await expect(
      migrateDataRoot({
        currentRoot: current,
        legacyCacheDir: join(root, 'no-cache'),
        target: join(current, 'inner')
      })
    ).rejects.toThrow('target directory cannot be inside current directory')
  })

  it('当前根位于 target 内部时拒绝（防祖先目标覆盖当前数据根）', async () => {
    const parent = join(root, 'parent')
    const current = join(parent, 'aurora')
    await mkdir(current, { recursive: true })
    await writeFile(join(current, 'settings.json'), '{}')

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: join(root, 'no-cache'), target: parent })
    ).rejects.toThrow('target directory cannot contain current directory')
  })

  it('target 与旧缓存目录重叠（相等/内部/包含）时拒绝', async () => {
    const current = join(root, 'aurora')
    const userData = join(root, 'userData')
    const legacy = join(userData, 'cache')
    await seedDataRoot(current)
    await seedLegacyCache(legacy)

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: legacy, target: legacy })
    ).rejects.toThrow('target directory cannot be inside legacy cache directory')
    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: legacy, target: join(legacy, 'inner') })
    ).rejects.toThrow('target directory cannot be inside legacy cache directory')
    // 当前根在 userData 之外时，target=userData 会包含旧缓存目录 → 同样拒绝
    const elsewhere = join(root, 'elsewhere-root')
    await mkdir(elsewhere, { recursive: true })
    await writeFile(join(elsewhere, 'settings.json'), '{}')
    await expect(
      migrateDataRoot({ currentRoot: elsewhere, legacyCacheDir: legacy, target: userData })
    ).rejects.toThrow('target directory cannot contain legacy cache directory')
  })

  it('复制失败时清理本次创建/验证为空的目标目录；源保持完整可重试', async () => {
    const current = join(root, 'aurora')
    const target = join(root, 'retry-root')
    await seedDataRoot(current)

    await expect(
      migrateDataRoot(
        { currentRoot: current, legacyCacheDir: join(root, 'no-cache'), target },
        {
          cp: async () => {
            throw new Error('cp boom')
          }
        }
      )
    ).rejects.toThrow('cp boom')
    // 半成品目标被尽力清理（否则重试报「must be empty」）
    await expect(readdir(target)).rejects.toThrow()

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: join(root, 'no-cache'), target })
    ).resolves.toEqual({ filesCopied: 5 })
    expect(await readFile(join(target, 'settings.json'), 'utf8')).toBe('{"theme":"dark"}')
  })

  it('旧缓存并入失败时同样清理目标（源与旧缓存均保留，可按原路径重试）', async () => {
    const current = join(root, 'aurora')
    const userData = join(root, 'userData')
    const legacy = join(userData, 'cache')
    const target = join(root, 'merge-root')
    await seedDataRoot(current)
    await seedLegacyCache(legacy)

    let calls = 0
    await expect(
      migrateDataRoot(
        { currentRoot: current, legacyCacheDir: legacy, target },
        {
          cp: async (source, to, options) => {
            calls += 1
            if (calls === 2) throw new Error('merge boom')
            await fsCp(source, to, options)
          }
        }
      )
    ).rejects.toThrow('merge boom')
    await expect(readdir(target)).rejects.toThrow()
    // 源与旧缓存都未被破坏
    expect(await readFile(join(current, 'settings.json'), 'utf8')).toBe('{"theme":"dark"}')
    expect(await readFile(join(legacy, 'tts', 'a.wav'), 'utf8')).toBe('wav')
  })

  it('源目录缺失时创建空目标并仅并入旧缓存（首启前迁移合法场景）', async () => {
    const current = join(root, 'absent-root')
    const legacy = join(root, 'userData', 'cache')
    const target = join(root, 'new-root')
    await seedLegacyCache(legacy)

    await expect(
      migrateDataRoot({ currentRoot: current, legacyCacheDir: legacy, target })
    ).resolves.toEqual({ filesCopied: 2 })
    expect(await readFile(join(target, 'cache', 'tts', 'a.wav'), 'utf8')).toBe('wav')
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
