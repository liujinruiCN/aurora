#!/usr/bin/env node
/**
 * 品牌图标构建（Plan 6 T1）
 *
 * 唯一源：resources/branding/app-icon.svg（1024 矢量）。
 * 产物（全部提交进 git —— 构建确定性优先，diff 中可审阅；重新生成用 `npm run build:icon`）：
 *   - resources/branding/app-icon.png       512×512（BrowserWindow icon / extraResources branding）
 *   - build/icon.ico                        16/24/32/48/64/128/256（electron-builder win.icon）
 *   - src/renderer/src/assets/app-icon.png  512×512（侧栏经 vite `import` 取 URL；与上一份字节一致）
 *
 * 用法：
 *   node scripts/build-icon.mjs               # 写回仓库默认路径
 *   node scripts/build-icon.mjs --out <dir>   # 全部产物落到 <dir> 下同名相对路径（测试隔离用）
 */
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pngToIco from 'png-to-ico'
import sharp from 'sharp'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

const argv = process.argv.slice(2)
const outIndex = argv.indexOf('--out')
const outValue = outIndex >= 0 ? argv[outIndex + 1] : undefined
if (outIndex >= 0 && (outValue === undefined || outValue.startsWith('--'))) {
  console.error('用法: node scripts/build-icon.mjs [--out <dir>]')
  process.exit(1)
}
const OUT_ROOT = outValue !== undefined ? resolve(outValue) : ROOT

const SVG_PATH = join(ROOT, 'resources', 'branding', 'app-icon.svg')
const PNG_SIZE = 512
const ICO_SIZES = [256, 128, 64, 48, 32, 24, 16]

const OUTPUTS = {
  'window png': join(OUT_ROOT, 'resources', 'branding', 'app-icon.png'),
  'installer ico': join(OUT_ROOT, 'build', 'icon.ico'),
  'renderer png': join(OUT_ROOT, 'src', 'renderer', 'src', 'assets', 'app-icon.png')
}

/** sharp 对 SVG 输入按目标尺寸光栅化（vector-aware resize），小尺寸不糊 */
async function renderPng(size) {
  return sharp(SVG_PATH).resize(size, size).png({ compressionLevel: 9 }).toBuffer()
}

async function main() {
  const png512 = await renderPng(PNG_SIZE)
  const icoFrames = []
  for (const size of ICO_SIZES) icoFrames.push(await renderPng(size))
  const ico = await pngToIco(icoFrames)

  const writes = [
    [OUTPUTS['window png'], png512],
    [OUTPUTS['renderer png'], png512],
    [OUTPUTS['installer ico'], ico]
  ]
  for (const [path, data] of writes) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
  }

  for (const [name, path] of Object.entries(OUTPUTS)) {
    const { size } = await stat(path)
    console.log(`[build-icon] ${name}: ${relative(ROOT, path) || path} (${(size / 1024).toFixed(1)} KB)`)
  }
  console.log(`[build-icon] done — sizes: png ${PNG_SIZE}×${PNG_SIZE}, ico [${ICO_SIZES.join(', ')}]`)
}

main().catch((err) => {
  console.error(`[build-icon] failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`)
  process.exit(1)
})
