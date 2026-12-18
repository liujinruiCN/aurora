import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

/**
 * 数据根指针（Plan 7 T1 / Rulings V1+V2）：
 * - 磁盘布局：默认数据根 `<userData>/aurora`；用户在设置页迁移后可指向任意目录。
 * - 指针固定存放于 `<defaultRoot>/data-root.json`，内容 `{version:1, path}`（绝对路径）。
 *   指针随默认根走（迁移目标里再出现指针不影响解析——解析只读默认根下的这一个文件）。
 * - 解析失败（JSON 损坏 / 形状不合法 / 未知版本 / 目标缺失或不可用）→ 回退默认根并
 *   console.warn；指针文件原样保留，绝不自动删除（V2：留给用户或后续迁移重写）。
 * - 同步 fs：解析必须发生在任何异步服务构建之前（boot 顺序确定性），文件仅几十字节，
 *   主进程启动期同步读取代价可忽略；写入同理由迁移 IPC 在复制完成后同步落盘。
 */

export const POINTER_FILE = 'data-root.json'
export const POINTER_VERSION = 1

/** 指针文件内容（版本化，便于以后不兼容演进） */
export interface DataRootPointer {
  version: number
  path: string
}

function pointerFilePath(defaultRoot: string): string {
  return join(defaultRoot, POINTER_FILE)
}

/** 回退告警统一格式：带上指针文件与原因，便于用户按日志定位 */
function warnFallback(defaultRoot: string, file: string, reason: string): void {
  console.warn(`[aurora] data-root pointer ignored (${reason}); using default root ${defaultRoot} [${file}]`)
}

/** 目标必须是已存在的目录（缺失/被文件占用/无权限均视为不可用 → 回退） */
function isUsableDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * 解析启动数据根：读 `<defaultRoot>/data-root.json`。
 * - 无指针 → defaultRoot；
 * - 有效指针（version=1、绝对路径、目标目录存在）→ 指针目标；
 * - 其余一律 defaultRoot + console.warn（指针不动）。
 */
export function resolveDataRoot(defaultRoot: string): string {
  const file = pointerFilePath(defaultRoot)
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return defaultRoot
    warnFallback(defaultRoot, file, `unreadable: ${(err as Error).message}`)
    return defaultRoot
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    warnFallback(defaultRoot, file, 'invalid JSON')
    return defaultRoot
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    warnFallback(defaultRoot, file, 'not a pointer object')
    return defaultRoot
  }
  const { version, path } = parsed as Partial<DataRootPointer>
  // 未知版本按损坏处理（回退 + 告警），不尝试猜测语义
  if (version !== POINTER_VERSION) {
    warnFallback(defaultRoot, file, `unsupported version ${String(version)}`)
    return defaultRoot
  }
  // 指针只接受绝对路径：相对路径会随 CWD 漂移（dev/build 启动目录不同）
  if (typeof path !== 'string' || path.trim().length === 0 || !isAbsolute(path)) {
    warnFallback(defaultRoot, file, 'path must be an absolute string')
    return defaultRoot
  }
  if (!isUsableDir(path)) {
    warnFallback(defaultRoot, file, `target missing or not a directory: ${path}`)
    return defaultRoot
  }
  return path
}

/**
 * 原子写入数据根指针（tmp + rename，同卷 rename 不产生半写文件）。
 * 供迁移在复制全部完成之后调用（顺序由调用方保证：copy 成功先于指针）。
 */
export function writeDataRootPointer(defaultRoot: string, target: string): void {
  mkdirSync(defaultRoot, { recursive: true })
  const file = pointerFilePath(defaultRoot)
  const tmp = `${file}.tmp`
  const payload: DataRootPointer = { version: POINTER_VERSION, path: target }
  try {
    writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
    renameSync(tmp, file)
  } catch (err) {
    // 尽力清理半成品 tmp，不掩盖原始错误
    try {
      rmSync(tmp, { force: true })
    } catch {
      // best-effort
    }
    throw err
  }
}

/** boot 推导出的全部数据路径（apps 一律以 dataRoot 为基，Plan 7 语义） */
export interface DataPaths {
  /** 默认根 `<userData>/aurora`（指针永远读这里；Task 2 迁移写这里） */
  defaultRoot: string
  /** 解析后的数据根（settings/记录库/practice 的基） */
  dataRoot: string
  /** 缓存根 `<dataRoot>/cache`（Ruling V1：缓存归属数据根，随迁移走） */
  cacheDir: string
  /** 默认模型目录 `<dataRoot>/models`（dev 由 main 改用仓库 resources/models；打包态用此值） */
  modelsDir: string
  /** 默认导出目录 `<dataRoot>/exports`（settings.storage 可覆盖） */
  exportsDir: string
  /** 记录库目录 `<dataRoot>/library`（含 weekly.json） */
  libraryDir: string
}

/**
 * 纯路径推导（除读指针文件外无副作用）：main/index.ts 只把 `app.getPath('userData')`
 * 交进来，boot wiring 的路径组合因此可在单测里以临时 userData 完整覆盖。
 */
export function deriveDataPaths(userData: string): DataPaths {
  const defaultRoot = join(userData, 'aurora')
  const dataRoot = resolveDataRoot(defaultRoot)
  return {
    defaultRoot,
    dataRoot,
    cacheDir: join(dataRoot, 'cache'),
    modelsDir: join(dataRoot, 'models'),
    exportsDir: join(dataRoot, 'exports'),
    libraryDir: join(dataRoot, 'library')
  }
}
