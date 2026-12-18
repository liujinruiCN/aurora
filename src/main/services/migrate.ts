import type { Stats } from 'node:fs'
import { existsSync } from 'node:fs'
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

/** userData 整树迁移入参（Plan 7 R / Ruling W2） */
export interface UserDataMigrationInput {
  /** 当前实际使用的 userData 根（迁移源；复制而非移动） */
  currentUserData: string
  /** 迁移目标（必须不存在或为空；不得与当前 userData 相等或互相包含） */
  target: string
}

/** 整树迁移结果：filesCopied = userData 树内（含 aurora/ 子目录）的文件数 */
export interface UserDataMigrationResult {
  filesCopied: number
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(comparable(parent), comparable(child))
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * 目标树文件数（walk；目标缺失或复制无产出 → 0）。
 * 完整性抽查用它替代根级 settings.json 标志物：settings 实际位于 `aurora/` 子目录，
 * 根级 settings.json 只是虚构标志物。
 */
async function countFilesOrZero(dir: string): Promise<number> {
  try {
    return await countFiles(dir)
  } catch {
    return 0
  }
}

/**
 * 用户数据整树迁移（Plan 7 R / Rulings W1+W2）：
 * 把当前 userData 树（设置/模型/记录库/导出/缓存/practice——含 aurora/ 子目录与旧
 * `<userData>/cache`）原样复制到空目标。**不再有旧缓存并入特例**：缓存本就位于
 * userData 树内，整树复制天然涵盖。
 * 注册表写入由调用方在成功后执行（顺序：copy → 抽查 → DataRoot → CleanupOld）。
 * - 守卫：目标与当前 userData 相同（含尾分隔符/大小写差异）、目标在当前树内、
 *   当前树在目标内一律拒绝——双向嵌套都会让 fs.cp 递归自复制。
 * - 复制或抽查失败时尽力删除本次创建/验证为空的目标，保证可重试；源始终原样保留
 *   （复制而非移动；旧目录由下次启动的 CleanupOld 清理）。
 * - 抽查口径（Rider v0.1.3）：`<target>/aurora` 存在，或目标树实际文件数 > 0。
 */
export async function migrateUserData(
  input: UserDataMigrationInput,
  io: MigrateIo = {}
): Promise<UserDataMigrationResult> {
  const { currentUserData, target } = input
  if (comparable(currentUserData) === comparable(target)) {
    throw new Error('target directory must differ from current directory')
  }
  if (isInside(currentUserData, target)) {
    throw new Error('target directory cannot be inside current directory')
  }
  if (isInside(target, currentUserData)) {
    throw new Error('target directory cannot contain current directory')
  }

  const currentAbs = resolve(currentUserData)
  const targetAbs = resolve(target)

  const targetInfo = await statOrNull(targetAbs)
  if (targetInfo) {
    if (!targetInfo.isDirectory()) throw new Error('target must be a directory')
    if ((await readdir(targetAbs)).length > 0) {
      throw new Error('target directory must be empty')
    }
  }

  const sourceInfo = await statOrNull(currentAbs)
  if (!sourceInfo) throw new Error('current user data directory is missing')
  if (!sourceInfo.isDirectory()) throw new Error('current path must be a directory')

  const copiedFiles = await countFiles(currentAbs)
  try {
    await mkdir(targetAbs, { recursive: true })
    await (io.cp ?? cp)(currentAbs, targetAbs, { recursive: true })
    // 注册表绝不能指向一份没有数据落盘的目录：`<target>/aurora` 存在（数据子树）或
    // 目标实际落有任意文件（walk 目标计数 > 0）即视为复制成功；复制「成功」但目标
    // 空无一物同样按失败处理，绝不写注册表。
    const targetFiles = await countFilesOrZero(targetAbs)
    if (targetFiles === 0 && !existsSync(join(targetAbs, 'aurora'))) {
      throw new Error('user data copy verification failed (no files copied to target)')
    }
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
