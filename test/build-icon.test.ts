import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * 品牌图标构建脚本测试（Plan 6 T1）：
 * 以 --out 临时目录真实运行 scripts/build-icon.mjs（sharp 渲染 svg → 512 png + 多尺寸 ico），
 * 断言产物尺寸/ICO 目录结构；并校验仓库内已提交的生成物与之一致可用。
 */

const ROOT = process.cwd()
const SCRIPT = join(ROOT, 'scripts', 'build-icon.mjs')

const cleanup: string[] = []

afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('scripts/build-icon.mjs', () => {
  it('从 svg 渲染 512 png（窗口 + 渲染层两份）与 7 尺寸 ico', async () => {
    const out = mkdtempSync(join(tmpdir(), 'aurora-build-icon-'))
    cleanup.push(out)
    execFileSync(process.execPath, [SCRIPT, '--out', out], { encoding: 'utf8', timeout: 60_000 })

    const pngPath = join(out, 'resources', 'branding', 'app-icon.png')
    const rendererPngPath = join(out, 'src', 'renderer', 'src', 'assets', 'app-icon.png')
    const icoPath = join(out, 'build', 'icon.ico')
    for (const path of [pngPath, rendererPngPath, icoPath]) {
      expect(existsSync(path), `missing: ${path}`).toBe(true)
    }

    const pngMeta = await sharp(pngPath).metadata()
    expect(pngMeta.format).toBe('png')
    expect(pngMeta.width).toBe(512)
    expect(pngMeta.height).toBe(512)
    // 侧栏副本与窗口 png 字节一致（单一渲染结果）
    expect(readFileSync(rendererPngPath).equals(readFileSync(pngPath))).toBe(true)

    // ICO 头：reserved=0 / type=1（icon）/ count=ICO_SIZES.length
    const ico = readFileSync(icoPath)
    expect(statSync(icoPath).size).toBeGreaterThan(10 * 1024)
    expect(ico.readUInt16LE(0)).toBe(0)
    expect(ico.readUInt16LE(2)).toBe(1)
    expect(ico.readUInt16LE(4)).toBe(7)
  })

  it('仓库内提交的生成物可用（build/icon.ico >10KB，两份 png 均 512）', async () => {
    const icoPath = join(ROOT, 'build', 'icon.ico')
    expect(existsSync(icoPath), 'build/icon.ico 必须入库（electron-builder 构建时读取）').toBe(true)
    expect(statSync(icoPath).size).toBeGreaterThan(10 * 1024)

    for (const png of ['resources/branding/app-icon.png', 'src/renderer/src/assets/app-icon.png']) {
      const meta = await sharp(join(ROOT, ...png.split('/'))).metadata()
      expect(meta.width, png).toBe(512)
      expect(meta.height, png).toBe(512)
    }
  })
})
