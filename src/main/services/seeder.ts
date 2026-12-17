import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

/**
 * 打包模型首次启动播种（Plan 5 T4，阻断项 I2）：
 * - 打包态把 extraResources/models-seed 的随包资产 **copy-if-missing** 到
 *   userData 模型目录，whisper + OCR 装好即用（纯离线首启可用）；
 * - 全程不覆盖、不删除用户资产：目标已存在的文件/目录一律不动；
 * - 成功一遍后写 `<modelsDir>/.seeded-v<N>` marker，之后不再重播
 *   （尊重用户对已播种文件的删除）；种子内容升级时调用方递增 markerVersion，
 *   旧版本 marker 不生效 → 仅补缺失文件；
 * - best-effort：任何失败只返回 `error` 字段（附已播种的部分结果），绝不抛出，
 *   保证 app 照常启动（模型缺失由各功能页自行提示）。
 */

export interface SeedModelsOptions {
  /** 随包种子目录（packaged: `process.resourcesPath/models-seed`；dev 不播种） */
  seedDir: string
  /** 用户模型目录（`<userData>/aurora/models`） */
  modelsDir: string
  /** marker 版本：随种子内容升级递增；默认 1 */
  markerVersion?: number
}

export interface SeedModelsResult {
  /** 本次实际拷贝的相对路径（相对 modelsDir；空数组 = 无动作） */
  seeded: string[]
  /** 播种失败详情（失败不抛出；seeded 为失败前的部分结果） */
  error?: string
}

/** marker 文件名前缀，完整名 `.seeded-v<N>` */
export const SEED_MARKER_PREFIX = '.seeded-v'

export function seedMarkerPath(modelsDir: string, markerVersion = 1): string {
  return join(modelsDir, `${SEED_MARKER_PREFIX}${markerVersion}`)
}

/** marker 内容（仅供诊断；有效性以 version 字段为准） */
interface SeedMarker {
  version: number
  seededAt: string
  files: string[]
}

/**
 * `.hashes.json`（含 .tmp 等变体）是安装侧的学习态缓存，不是种子资产：
 * 随包携带会被拷进用户目录，污染后续下载/导入的 sha 校验（Ruling Q9）。
 */
function isSeedExcluded(name: string): boolean {
  return name.startsWith('.hashes.json')
}

/**
 * marker 有效 = 可读、可解析、version 与文件名一致。
 * 缺失或损坏（如断电截断、半写）一律视为未完成 → 重新播种（仍只补缺失）。
 */
async function markerValid(markerPath: string, markerVersion: number): Promise<boolean> {
  try {
    const parsed = JSON.parse(await readFile(markerPath, 'utf8')) as unknown
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as { version?: unknown }).version === markerVersion
    )
  } catch {
    return false
  }
}

/**
 * 递归 copy-if-missing：逐文件判断目标是否缺失，缺失才拷贝并记录相对路径；
 * 已存在的文件一律不动（用户资产/删除意图优先）；种子是目录而目标同名路径
 * 是文件（类型冲突）时跳过该分支，同样不覆盖。
 */
async function copyMissing(
  srcDir: string,
  destDir: string,
  modelsDir: string,
  seeded: string[]
): Promise<void> {
  const entries = await readdir(srcDir, { withFileTypes: true })
  for (const entry of entries) {
    if (isSeedExcluded(entry.name)) continue
    const src = join(srcDir, entry.name)
    const dest = join(destDir, entry.name)
    if (entry.isDirectory()) {
      const existing = await stat(dest).catch(() => null)
      if (existing !== null && !existing.isDirectory()) continue
      await mkdir(dest, { recursive: true })
      await copyMissing(src, dest, modelsDir, seeded)
      continue
    }
    if (existsSync(dest)) continue
    await copyFile(src, dest)
    seeded.push(relative(modelsDir, dest))
  }
}

/** 版本升级后清掉旧版本 marker（仅精确匹配 `.seeded-v<数字>`，不碰用户文件） */
async function removeStaleMarkers(modelsDir: string, markerVersion: number): Promise<void> {
  const keep = `${SEED_MARKER_PREFIX}${markerVersion}`
  for (const name of await readdir(modelsDir)) {
    if (name === keep || !/^\.seeded-v\d+$/.test(name)) continue
    await rm(join(modelsDir, name), { force: true })
  }
}

export async function seedModels(options: SeedModelsOptions): Promise<SeedModelsResult> {
  const { seedDir, modelsDir, markerVersion = 1 } = options
  const seeded: string[] = []
  const markerPath = seedMarkerPath(modelsDir, markerVersion)

  if (await markerValid(markerPath, markerVersion)) return { seeded }

  // 种子目录缺失/不可读（dev 直用 resources/models，或打包未带种子）→ 静默无需播种
  try {
    await readdir(seedDir)
  } catch {
    return { seeded }
  }

  try {
    await mkdir(modelsDir, { recursive: true })
    await copyMissing(seedDir, modelsDir, modelsDir, seeded)
    const marker: SeedMarker = {
      version: markerVersion,
      seededAt: new Date().toISOString(),
      files: seeded
    }
    await writeFile(markerPath, `${JSON.stringify(marker, null, 2)}\n`, 'utf8')
    await removeStaleMarkers(modelsDir, markerVersion)
  } catch (err) {
    return { seeded, error: err instanceof Error ? err.message : String(err) }
  }
  return { seeded }
}
