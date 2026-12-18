import type { Stats } from 'node:fs'
import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'

/**
 * 存储目录迁移（Plan 6 T6 / issue #3，Ruling U2）：
 * 纯文件操作 + settings 解析，不依赖 electron，便于单测。
 * - 目标必须不存在或为空目录（同路径/子目录/文件目标一律拒绝）；
 * - 只复制不移动：源目录保留，迁移完成由调用方写 settings（copy 先于 settings 写入）；
 * - 源目录缺失时仅创建空目标目录并返回 0（首次使用前迁移是合法场景）。
 * - 复制失败（fs.cp 抛错）时尽力删除目标目录再重抛：目标要么由本次调用创建、要么已被
 *   验证为空，删除可避免半成品目录让重试报「target directory must be empty」（T8 rider）。
 *   注意：复制成功后调用方 patch settings 失败不在此清理范围——数据已完整落盘，保留目标。
 */

/** 可注入的文件操作（测试注入失败的 cp / 记录 rm 调用） */
export interface MigrateIo {
  cp?: (source: string, target: string, options: { recursive: true }) => Promise<void>
  rm?: (target: string, options: { recursive: true; force: true }) => Promise<void>
}

/** 路径比较口径：Windows 大小写不敏感 */
function comparable(path: string): string {
  const abs = resolve(path)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

/** stat 的 ENOENT 归一为 null，其他错误照常抛出 */
async function statOrNull(path: string): Promise<Stats | null> {
  try {
    return await stat(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** 递归统计普通文件数（复制文件数 = 迁移结果计数） */
async function countFiles(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true })
  let total = 0
  for (const entry of entries) {
    if (entry.isDirectory()) {
      total += await countFiles(join(dir, entry.name))
    } else if (entry.isFile()) {
      total += 1
    }
  }
  return total
}

/**
 * 递归复制 current → target，返回复制的文件数。
 * 校验顺序：同路径 → 目标在源内部 → 目标类型/非空 → 源类型；全部通过后才动文件系统。
 * 复制失败时尽力删除目标（本次创建或验证为空），随后重抛原始错误。
 */
export async function migrateDirectory(
  current: string,
  target: string,
  io: MigrateIo = {}
): Promise<number> {
  if (comparable(current) === comparable(target)) {
    throw new Error('target directory must differ from current directory')
  }
  const currentAbs = resolve(current)
  const targetAbs = resolve(target)
  // 目标嵌在源目录内部时 cp 会递归自我复制（无限增长），直接拒绝
  const rel = relative(currentAbs, targetAbs)
  if (rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)) {
    throw new Error('target directory cannot be inside current directory')
  }

  const targetInfo = await statOrNull(targetAbs)
  if (targetInfo) {
    if (!targetInfo.isDirectory()) throw new Error('target must be a directory')
    if ((await readdir(targetAbs)).length > 0) {
      throw new Error('target directory must be empty')
    }
  }

  const sourceInfo = await statOrNull(currentAbs)
  if (!sourceInfo) {
    await mkdir(targetAbs, { recursive: true })
    return 0
  }
  if (!sourceInfo.isDirectory()) throw new Error('current path must be a directory')

  const copiedFiles = await countFiles(currentAbs)
  await mkdir(targetAbs, { recursive: true })
  // fs.cp 对已存在的空目录是「并入」语义（目标不会多一层源目录名）
  try {
    await (io.cp ?? cp)(currentAbs, targetAbs, { recursive: true })
  } catch (err) {
    // 到此为止目标必为本次创建或已验证为空：复制失败时删除半成品，保证同一路径可重试；
    // 清理本身失败不掩盖原始错误（尽力而为，随后重抛 cp 错误）
    try {
      await (io.rm ?? rm)(targetAbs, { recursive: true, force: true })
    } catch {
      // best-effort：目标可能被占用/权限不足，交由调用方看到原始复制错误
    }
    throw err
  }
  return copiedFiles
}

/** dataRoot 整根迁移入参（Plan 7 T2） */
export interface DataRootMigrationInput {
  /** 当前解析出的数据根（迁移源；复制而非移动） */
  currentRoot: string
  /** 旧版本缓存 <userData>/cache（目标 cache 缺失/为空时并入；不存在则跳过） */
  legacyCacheDir: string
  /** 迁移目标（必须不存在或为空；不得与当前根/旧缓存目录重叠） */
  target: string
}

/** 整根迁移结果：filesCopied = 数据根内文件数 + 并入旧缓存的文件数 */
export interface DataRootMigrationResult {
  filesCopied: number
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(comparable(parent), comparable(child))
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * 旧缓存并入（Ruling V1）：仅当旧目录存在且目标 cache 缺失或为空时复制；
 * 复制过来的根 cache 非空即视为权威内容（跳过旧缓存）。返回并入的文件数。
 */
async function mergeLegacyCache(
  legacyCacheDir: string,
  cacheTarget: string,
  io: MigrateIo
): Promise<number> {
  const legacyInfo = await statOrNull(legacyCacheDir)
  if (!legacyInfo || !legacyInfo.isDirectory()) return 0
  const cacheInfo = await statOrNull(cacheTarget)
  if (cacheInfo) {
    if (!cacheInfo.isDirectory()) return 0
    if ((await readdir(cacheTarget)).length > 0) return 0
  }
  const files = await countFiles(legacyCacheDir)
  await (io.cp ?? cp)(legacyCacheDir, cacheTarget, { recursive: true })
  return files
}

/**
 * 数据根整根迁移（Plan 7 T2 / Rulings V1+V2）：复制整个数据根到空目标，并把旧
 * `<userData>/cache` 并入 target/cache（目标 cache 缺失/为空时）；指针写入由调用方
 * 在成功后执行（顺序：copy → 指针，见 settings:migrate）。
 * - 守卫：目标与当前根相同 / 目标在当前根内 / 当前根在目标内 / 目标与旧缓存重叠
 *   （相等/内部/包含）一律拒绝——双向嵌套都会让 fs.cp 递归自复制。
 * - 复制失败（主复制或旧缓存并入）时尽力删除本次创建/验证为空的目标，保证可重试；
 *   源与旧缓存始终原样保留（复制而非移动，旧目录由用户确认后手动清理）。
 * - 源缺失时创建空目标并仅并入旧缓存（首启前迁移是合法场景）。
 */
export async function migrateDataRoot(
  input: DataRootMigrationInput,
  io: MigrateIo = {}
): Promise<DataRootMigrationResult> {
  const { currentRoot, legacyCacheDir, target } = input
  if (comparable(currentRoot) === comparable(target)) {
    throw new Error('target directory must differ from current directory')
  }
  if (isInside(currentRoot, target)) {
    throw new Error('target directory cannot be inside current directory')
  }
  if (isInside(target, currentRoot)) {
    throw new Error('target directory cannot contain current directory')
  }
  if (comparable(legacyCacheDir) === comparable(target) || isInside(legacyCacheDir, target)) {
    throw new Error('target directory cannot be inside legacy cache directory')
  }
  if (isInside(target, legacyCacheDir)) {
    throw new Error('target directory cannot contain legacy cache directory')
  }

  const currentAbs = resolve(currentRoot)
  const legacyAbs = resolve(legacyCacheDir)
  const targetAbs = resolve(target)

  const targetInfo = await statOrNull(targetAbs)
  if (targetInfo) {
    if (!targetInfo.isDirectory()) throw new Error('target must be a directory')
    if ((await readdir(targetAbs)).length > 0) {
      throw new Error('target directory must be empty')
    }
  }

  const sourceInfo = await statOrNull(currentAbs)
  if (sourceInfo && !sourceInfo.isDirectory()) {
    throw new Error('current path must be a directory')
  }

  let copiedFiles = 0
  try {
    await mkdir(targetAbs, { recursive: true })
    if (sourceInfo) {
      copiedFiles = await countFiles(currentAbs)
      await (io.cp ?? cp)(currentAbs, targetAbs, { recursive: true })
    }
    copiedFiles += await mergeLegacyCache(legacyAbs, join(targetAbs, 'cache'), io)
  } catch (err) {
    // 目标必为本次创建或已验证为空：整次迁移失败删除半成品，保证同一路径可重试；
    // 清理失败不掩盖原始错误（尽力而为）
    try {
      await (io.rm ?? rm)(targetAbs, { recursive: true, force: true })
    } catch {
      // best-effort：目标可能被占用/权限不足，交由调用方看到原始迁移错误
    }
    throw err
  }
  return { filesCopied: copiedFiles }
}

/** settings.storage 目录偏好（JSON 损坏时字段可能是任意值） */
export interface StorageDirPrefs {
  modelsDir?: unknown
  exportsDir?: unknown
}

export interface StorageDirs {
  modelsDir: string
  exportsDir: string
}

function pickDir(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 ? value : fallback
}

/**
 * 启动解析（main/index.ts）：settings 覆盖优先，null/空串/损坏类型回退默认目录。
 * storage 整体缺失（settings.json 手改成 null）时同样回退。
 */
export function resolveStorageDirs(
  prefs: StorageDirPrefs | null | undefined,
  defaults: StorageDirs
): StorageDirs {
  return {
    modelsDir: pickDir(prefs?.modelsDir, defaults.modelsDir),
    exportsDir: pickDir(prefs?.exportsDir, defaults.exportsDir)
  }
}
