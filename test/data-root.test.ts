import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  POINTER_FILE,
  deriveDataPaths,
  resolveDataRoot,
  writeDataRootPointer
} from '../src/main/services/data-root'

let root: string
let warn: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aurora-dataroot-'))
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  warn.mockRestore()
  await rm(root, { recursive: true, force: true })
})

async function writePointer(defaultRoot: string, payload: unknown): Promise<void> {
  await mkdir(defaultRoot, { recursive: true })
  await writeFile(join(defaultRoot, POINTER_FILE), JSON.stringify(payload), 'utf8')
}

describe('resolveDataRoot（Plan 7 T1 / Ruling V2）', () => {
  it('无指针文件 → 默认根（不告警）', () => {
    const defaultRoot = join(root, 'aurora')

    expect(resolveDataRoot(defaultRoot)).toBe(defaultRoot)
    expect(warn).not.toHaveBeenCalled()
  })

  it('默认根目录本身不存在时同样回退默认根（启动首跑不建目录）', () => {
    const defaultRoot = join(root, 'missing', 'aurora')

    expect(resolveDataRoot(defaultRoot)).toBe(defaultRoot)
    expect(existsSync(defaultRoot)).toBe(false)
    expect(warn).not.toHaveBeenCalled()
  })

  it('有效指针 {version:1,path} → 目标目录', async () => {
    const defaultRoot = join(root, 'aurora')
    const target = join(root, 'moved-root')
    await mkdir(target, { recursive: true })
    await writePointer(defaultRoot, { version: 1, path: target })

    expect(resolveDataRoot(defaultRoot)).toBe(target)
    expect(warn).not.toHaveBeenCalled()
  })

  it('指针 JSON 损坏 → 默认根 + console.warn', async () => {
    const defaultRoot = join(root, 'aurora')
    await mkdir(defaultRoot, { recursive: true })
    await writeFile(join(defaultRoot, POINTER_FILE), '{"version":1,"path":', 'utf8')

    expect(resolveDataRoot(defaultRoot)).toBe(defaultRoot)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('指针可解析但形状不合法（非对象 / 缺 path）→ 默认根 + warn', async () => {
    const defaultRoot = join(root, 'aurora')
    await writePointer(defaultRoot, ['not', 'a', 'pointer'])

    expect(resolveDataRoot(defaultRoot)).toBe(defaultRoot)
    expect(warn).toHaveBeenCalledTimes(1)

    await writePointer(defaultRoot, { version: 1 })
    expect(resolveDataRoot(defaultRoot)).toBe(defaultRoot)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('指针目标不存在 → 默认根 + console.warn，且指针文件原样保留（V2）', async () => {
    const defaultRoot = join(root, 'aurora')
    const missing = join(root, 'gone-root')
    await writePointer(defaultRoot, { version: 1, path: missing })
    const before = await readFile(join(defaultRoot, POINTER_FILE), 'utf8')

    expect(resolveDataRoot(defaultRoot)).toBe(defaultRoot)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(await readFile(join(defaultRoot, POINTER_FILE), 'utf8')).toBe(before)
  })

  it('指针目标存在但不是目录 → 默认根 + warn', async () => {
    const defaultRoot = join(root, 'aurora')
    const fileTarget = join(root, 'not-a-dir')
    await writeFile(fileTarget, 'x')
    await writePointer(defaultRoot, { version: 1, path: fileTarget })

    expect(resolveDataRoot(defaultRoot)).toBe(defaultRoot)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('指针版本不为 1 → 默认根 + warn（未知版本按损坏处理）', async () => {
    const defaultRoot = join(root, 'aurora')
    const target = join(root, 'moved-root')
    await mkdir(target, { recursive: true })
    await writePointer(defaultRoot, { version: 2, path: target })

    expect(resolveDataRoot(defaultRoot)).toBe(defaultRoot)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('指针路径为相对路径 → 默认根 + warn（指针只接受绝对路径）', async () => {
    const defaultRoot = join(root, 'aurora')
    await writePointer(defaultRoot, { version: 1, path: 'relative/root' })

    expect(resolveDataRoot(defaultRoot)).toBe(defaultRoot)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('writeDataRootPointer（Plan 7 T1）', () => {
  it('原子写入 {version:1,path}：目录自动创建、无 tmp 残留', async () => {
    const defaultRoot = join(root, 'aurora')
    const target = join(root, 'moved-root')

    writeDataRootPointer(defaultRoot, target)

    const raw = await readFile(join(defaultRoot, POINTER_FILE), 'utf8')
    expect(JSON.parse(raw)).toEqual({ version: 1, path: target })
    // tmp+rename：临时文件不留在磁盘上
    expect((await readdir(defaultRoot)).sort()).toEqual([POINTER_FILE])
  })

  it('二次写入覆盖旧指针（迁移重跑/改目标）', async () => {
    const defaultRoot = join(root, 'aurora')
    const first = join(root, 'first-root')
    const second = join(root, 'second-root')
    await mkdir(first, { recursive: true })
    await mkdir(second, { recursive: true })

    writeDataRootPointer(defaultRoot, first)
    expect(resolveDataRoot(defaultRoot)).toBe(first)

    writeDataRootPointer(defaultRoot, second)
    expect(resolveDataRoot(defaultRoot)).toBe(second)
    expect((await readdir(defaultRoot)).sort()).toEqual([POINTER_FILE])
  })
})

describe('deriveDataPaths（Plan 7 T1，boot 路径推导）', () => {
  it('无指针 → 默认根及其子路径（cache 归属数据根，Ruling V1）', () => {
    const userData = join(root, 'userData')
    const defaultRoot = join(userData, 'aurora')

    expect(deriveDataPaths(userData)).toEqual({
      defaultRoot,
      dataRoot: defaultRoot,
      cacheDir: join(defaultRoot, 'cache'),
      modelsDir: join(defaultRoot, 'models'),
      exportsDir: join(defaultRoot, 'exports'),
      libraryDir: join(defaultRoot, 'library')
    })
  })

  it('有指针 → dataRoot/cache/models/exports/library 全部落在目标根下，defaultRoot 不变', async () => {
    const userData = join(root, 'userData')
    const defaultRoot = join(userData, 'aurora')
    const target = join(root, 'moved-root')
    await mkdir(target, { recursive: true })
    await writePointer(defaultRoot, { version: 1, path: target })

    expect(deriveDataPaths(userData)).toEqual({
      defaultRoot,
      dataRoot: target,
      cacheDir: join(target, 'cache'),
      modelsDir: join(target, 'models'),
      exportsDir: join(target, 'exports'),
      libraryDir: join(target, 'library')
    })
  })
})
