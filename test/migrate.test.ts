import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrateDirectory, migrateUserData, resolveStorageDirs } from '../src/main/services/migrate'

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

describe('migrateUserData（Plan 7 R / Rulings W1+W2）', () => {
  /** 典型 userData 树：aurora/{settings,models(嵌套),library,exports} + 根级 cache + Chromium 文件（7 个文件） */
  async function seedUserData(dir: string): Promise<void> {
    await mkdir(join(dir, 'aurora', 'models', 'tts-zh'), { recursive: true })
    await mkdir(join(dir, 'aurora', 'library'), { recursive: true })
    await mkdir(join(dir, 'aurora', 'exports'), { recursive: true })
    await mkdir(join(dir, 'cache', 'tts'), { recursive: true })
    await writeFile(join(dir, 'aurora', 'settings.json'), '{"theme":"dark"}')
    await writeFile(join(dir, 'aurora', 'models', 'ggml-base.bin'), 'model')
    await writeFile(join(dir, 'aurora', 'models', 'tts-zh', 'model.onnx'), 'tts')
    await writeFile(join(dir, 'aurora', 'library', 'index.json'), '[]')
    await writeFile(join(dir, 'aurora', 'exports', 'out.srt'), 'sub')
    await writeFile(join(dir, 'cache', 'tts', 'a.wav'), 'wav')
    await writeFile(join(dir, 'Preferences'), '{}')
  }

  it('复制整个 userData 树（aurora/ 子目录 + 根级 cache + Chromium 文件）并返回文件数；源保留', async () => {
    const current = join(root, 'userData')
    const target = join(root, 'new-user-data')
    await seedUserData(current)

    await expect(migrateUserData({ currentUserData: current, target })).resolves.toEqual({
      filesCopied: 7
    })
    // 设置/模型/记录/导出（aurora/ 子目录）逐字复制
    expect(await readFile(join(target, 'aurora', 'settings.json'), 'utf8')).toBe(
      '{"theme":"dark"}'
    )
    expect(await readFile(join(target, 'aurora', 'models', 'ggml-base.bin'), 'utf8')).toBe(
      'model'
    )
    expect(await readFile(join(target, 'aurora', 'models', 'tts-zh', 'model.onnx'), 'utf8')).toBe(
      'tts'
    )
    expect(await readFile(join(target, 'aurora', 'library', 'index.json'), 'utf8')).toBe('[]')
    expect(await readFile(join(target, 'aurora', 'exports', 'out.srt'), 'utf8')).toBe('sub')
    // 旧缓存不再特殊并入：根级 cache 与其余 userData 文件随整树原样复制
    expect(await readFile(join(target, 'cache', 'tts', 'a.wav'), 'utf8')).toBe('wav')
    expect(await readFile(join(target, 'Preferences'), 'utf8')).toBe('{}')
    // 复制而非移动：源目录原样保留（由重启后的 CleanupOld 清理）
    expect(await readFile(join(current, 'aurora', 'settings.json'), 'utf8')).toBe(
      '{"theme":"dark"}'
    )
  })

  it('目标为空目录时允许（内容并入该目录）', async () => {
    const current = join(root, 'userData')
    const target = join(root, 'empty-target')
    await seedUserData(current)
    await mkdir(target, { recursive: true })

    await expect(migrateUserData({ currentUserData: current, target })).resolves.toEqual({
      filesCopied: 7
    })
    expect(await readFile(join(target, 'aurora', 'settings.json'), 'utf8')).toBe(
      '{"theme":"dark"}'
    )
  })

  it('目标已存在且有内容时拒绝，不覆盖现有文件', async () => {
    const current = join(root, 'userData')
    const target = join(root, 'occupied')
    await seedUserData(current)
    await mkdir(target, { recursive: true })
    await writeFile(join(target, 'keep.txt'), 'keep')

    await expect(migrateUserData({ currentUserData: current, target })).rejects.toThrow(
      'target directory must be empty'
    )
    expect(await readdir(target)).toEqual(['keep.txt'])
  })

  it('目标路径是文件时拒绝', async () => {
    const current = join(root, 'userData')
    await seedUserData(current)
    const fileTarget = join(root, 'plain.txt')
    await writeFile(fileTarget, 'x')

    await expect(
      migrateUserData({ currentUserData: current, target: fileTarget })
    ).rejects.toThrow('target must be a directory')
  })

  it('目标与当前 userData 相同（含尾分隔符差异）时拒绝', async () => {
    const current = join(root, 'userData')
    await seedUserData(current)

    await expect(migrateUserData({ currentUserData: current, target: current })).rejects.toThrow(
      'target directory must differ from current directory'
    )
    await expect(
      migrateUserData({ currentUserData: current, target: `${current}/` })
    ).rejects.toThrow('target directory must differ from current directory')
  })

  it('目标位于当前树内 / 当前树位于目标内时拒绝（防递归自复制）', async () => {
    const current = join(root, 'userData')
    await seedUserData(current)

    await expect(
      migrateUserData({ currentUserData: current, target: join(current, 'inner') })
    ).rejects.toThrow('target directory cannot be inside current directory')

    await expect(
      migrateUserData({ currentUserData: current, target: root })
    ).rejects.toThrow('target directory cannot contain current directory')
  })

  it('当前 userData 缺失时拒绝，不创建目标', async () => {
    const current = join(root, 'absent-user-data')
    const target = join(root, 'new-user-data')

    await expect(migrateUserData({ currentUserData: current, target })).rejects.toThrow(
      'current user data directory is missing'
    )
    await expect(readdir(target)).rejects.toThrow()
  })

  it('复制失败时清理本次创建/验证为空的目标目录；源保持完整可重试', async () => {
    const current = join(root, 'userData')
    const target = join(root, 'retry-target')
    await seedUserData(current)

    await expect(
      migrateUserData(
        { currentUserData: current, target },
        {
          cp: async () => {
            throw new Error('cp boom')
          }
        }
      )
    ).rejects.toThrow('cp boom')
    // 半成品目标被尽力清理（否则重试报「must be empty」）
    await expect(readdir(target)).rejects.toThrow()

    await expect(migrateUserData({ currentUserData: current, target })).resolves.toEqual({
      filesCopied: 7
    })
    expect(await readFile(join(target, 'aurora', 'settings.json'), 'utf8')).toBe(
      '{"theme":"dark"}'
    )
  })

  it('复制“成功”但目标无任何文件（注入 no-op cp）→ 拒绝并清理目标，注册表前置不满足', async () => {
    const current = join(root, 'userData')
    const target = join(root, 'empty-copy-target')
    await seedUserData(current)

    // 注入 no-op cp：fs 层不抛错，但目标树 0 文件且无 aurora/ → 抽查失败
    await expect(
      migrateUserData({ currentUserData: current, target }, { cp: async () => undefined })
    ).rejects.toThrow('user data copy verification failed')
    await expect(readdir(target)).rejects.toThrow()
    // 源数据完好，可按原路径重试
    expect(await readFile(join(current, 'aurora', 'settings.json'), 'utf8')).toBe(
      '{"theme":"dark"}'
    )
  })

  it('目标树有任意文件即视为有效（不再要求根级 settings.json 标志物）', async () => {
    const current = join(root, 'flat-user-data')
    const target = join(root, 'flat-target')
    await mkdir(current, { recursive: true })
    await writeFile(join(current, 'settings.json'), '{}')

    await expect(migrateUserData({ currentUserData: current, target })).resolves.toEqual({
      filesCopied: 1
    })
    expect(await readFile(join(target, 'settings.json'), 'utf8')).toBe('{}')
  })

  it('仅有 Chromium 根文件（Preferences，无 aurora/）也视为有效（文件计数 > 0）', async () => {
    const current = join(root, 'chromium-only-user-data')
    const target = join(root, 'chromium-target')
    await mkdir(current, { recursive: true })
    await writeFile(join(current, 'Preferences'), '{}')

    await expect(migrateUserData({ currentUserData: current, target })).resolves.toEqual({
      filesCopied: 1
    })
    expect(await readFile(join(target, 'Preferences'), 'utf8')).toBe('{}')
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
