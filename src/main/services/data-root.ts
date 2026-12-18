import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { isAbsolute, join, normalize, relative, resolve } from 'node:path'

/**
 * 用户数据位置（Plan 7 R / Rulings W1+W2——取代旧的指针文件方案）：
 * - 位置记录在 `HKCU\Software\Aurora`：`DataRoot`（REG_SZ，新 userData 根）与
 *   `CleanupOld`（REG_SZ，迁移前的旧 userData，下次启动清理）。
 * - 启动最早期（app ready 之前）读 `DataRoot` 并 `app.setPath('userData', 值)`：
 *   迁移后默认目录不留任何文件，仅注册表保留一条位置记录（唯一的系统集成）。
 * - 校验：绝对路径 + 目标存在且是目录；缺失/非法值 → 忽略并回退默认 userData
 *   （非法但已设置的值 console.warn，用户可自诊断）。
 * - 迁移：复制整个 userData 树 → 写 DataRoot → 写 CleanupOld → 自动重启；下次启动在新根
 *   运行时异步 `fs.rm` 清理旧目录（重启后旧 profile 的锁文件自然释放，maxRetries 宽限），
 *   删除成功后才删除 CleanupOld；失败保留记录（告警），下次启动自动重试。
 *   任何失败都不得先写注册表（复制成功是写入的前置）。
 * - AURORA_USER_DATA（dev/e2e）优先且完全跳过注册表：本模块的函数在测试中一律注入
 *   假 exec/fsRm，绝不触碰真实 HKCU。
 */

export const REG_KEY = 'HKCU\\Software\\Aurora'
export const REG_VALUE_DATA_ROOT = 'DataRoot'
export const REG_VALUE_CLEANUP_OLD = 'CleanupOld'

/** 注册表读写端口（生产 = createRegistryOps；测试注入假实现，绝不触碰真实 HKCU） */
export interface RegistryOps {
  /** 读 REG_SZ / REG_EXPAND_SZ 值；缺失/读取失败/输出不可解析 → null */
  query(name: string): string | null
  /** 写 REG_SZ 值（建键 + /f 覆盖）；失败仅告警，不抛出 */
  set(name: string, value: string): void
  /** 删除值；缺失/失败均静默（no-op） */
  remove(name: string): void
}

/** `reg query` 成功输出里的值行：`    DataRoot    REG_SZ    D:\Aurora`（空白容忍） */
function parseRegValue(output: string, name: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    // Rider v0.1.3：手改注册表可能写入 REG_EXPAND_SZ，两种字符串类型都接受
    const match = /^\s*(\S+)\s+REG_(?:SZ|EXPAND_SZ)\s+(.*)$/.exec(line)
    if (match === null) continue
    if (match[1]?.toLowerCase() !== name.toLowerCase()) continue
    const value = match[2]?.trim() ?? ''
    return value.length > 0 ? value : null
  }
  return null
}

/**
 * 同步命令执行端口（execFileSync 子集）。`windowsVerbatimArguments` 是 spawnSync 的
 * 运行时选项，但 @types/node 的 ExecFileSyncOptions 未收录，这里自行扩展；
 * 单测注入假实现，绝不触碰真实 HKCU。
 */
export type ExecFileSyncLike = (
  file: string,
  args: string[],
  options: {
    encoding: 'utf8'
    windowsHide?: boolean
    windowsVerbatimArguments?: boolean
    /** stderr 不继承：reg 缺失值的英文 ERROR 行不应污染应用日志 */
    stdio?: ['ignore', 'pipe', 'ignore']
  }
) => string

const defaultExec = execFileSync as unknown as ExecFileSyncLike

export interface RegistryOpsOptions {
  /** 注册表键（默认生产键；集成测试用 `HKCU\\Software\\AuroraTestIt` 避免污染） */
  key?: string
  /** 命令执行器（默认 execFileSync） */
  exec?: ExecFileSyncLike
}

/** 键白名单：内部常量形态（HKCU\Software\<Name>），把注入面锁死在常量上 */
const SAFE_KEY = /^HKCU\\Software\\[A-Za-z0-9_]+$/i
/** 值名白名单（DataRoot / CleanupOld 等内部常量） */
const SAFE_VALUE_NAME = /^[A-Za-z0-9_]+$/

/**
 * reg.exe 后端。
 * - set/remove：参数一律 argv 数组（reg add/delete），不经过 shell；
 * - query：**必须经 cmd.exe + chcp 65001**——reg.exe 的管道输出沿用控制台代码页
 *   （简中系统 cp936），直接 `encoding:'utf8'` 解码中文路径会变乱码；cmd 先切 UTF-8
 *   再 reg query，stdout 即为 UTF-8。命令串含 `&` 串联与内嵌引号，必须作为 cmd /c 的
 *   **单个参数**传递，并开 `windowsVerbatimArguments`（Node 默认 argv 转义会把内嵌
 *   `"` 变成 `\"`，cmd 不认反斜杠转义 → 解析失败）；键/值名经白名单断言，无注入面。
 * query 失败 → null；set/remove 失败 → 告警/no-op（迁移主流程不因注册表权限崩溃）。
 */
export function createRegistryOps(options: RegistryOpsOptions = {}): RegistryOps {
  const key = options.key ?? REG_KEY
  const exec = options.exec ?? defaultExec
  if (!SAFE_KEY.test(key)) throw new Error(`invalid registry key: ${key}`)
  const assertName = (name: string): void => {
    if (!SAFE_VALUE_NAME.test(name)) throw new Error(`invalid registry value name: ${name}`)
  }
  const runReg = (args: string[]): string | null => {
    try {
      const out = exec('reg', args, {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      })
      return typeof out === 'string' ? out : String(out)
    } catch {
      return null
    }
  }
  return {
    query(name) {
      assertName(name)
      const command = `chcp 65001>nul & reg query "${key}" /v ${name}`
      try {
        const out = exec('cmd', ['/d', '/s', '/c', command], {
          encoding: 'utf8',
          windowsHide: true,
          windowsVerbatimArguments: true,
          stdio: ['ignore', 'pipe', 'ignore']
        })
        return parseRegValue(typeof out === 'string' ? out : String(out), name)
      } catch {
        return null
      }
    },
    set(name, value) {
      assertName(name)
      const out = runReg(['add', key, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'])
      if (out === null) console.warn(`[aurora] registry write failed: ${key}\\${name}`)
    },
    remove(name) {
      assertName(name)
      runReg(['delete', key, '/v', name, '/f'])
    }
  }
}

/** 路径比较口径：Windows 大小写不敏感（resolve 消除尾分隔符/相对段） */
function comparable(path: string): string {
  const abs = resolve(path)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function samePath(a: string, b: string): boolean {
  return comparable(a) === comparable(b)
}

/** child 是否位于 parent 树内（不含相等：相等由 samePath 单独判定） */
function isInside(parent: string, child: string): boolean {
  const rel = relative(comparable(parent), comparable(child))
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

function isExistingDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * 启动 override 解析（W1）：注册表 DataRoot → 新 userData；无效/缺失/与默认相同时 null。
 * 已设置但不可用的值必须告警（用户手动改坏注册表时可在日志定位）；默认相等视为无事发生。
 */
export function resolveUserDataOverride(
  defaultUserData: string,
  ops: RegistryOps
): string | null {
  const raw = ops.query(REG_VALUE_DATA_ROOT)
  if (raw === null) return null
  const value = raw.trim()
  if (value.length === 0) return null
  if (!isAbsolute(value)) {
    console.warn(`[aurora] registry data root ignored (not absolute): ${value}`)
    return null
  }
  const normalized = normalize(value)
  if (!isExistingDirectory(normalized)) {
    console.warn(`[aurora] registry data root ignored (missing or not a directory): ${normalized}`)
    return null
  }
  if (samePath(normalized, defaultUserData)) return null
  return normalized
}

export interface CleanupDeps {
  /** 当前（新）userData：待清理目录与它相同/是其祖先时绝不删除 */
  currentUserData: string
  /** 递归删除执行器（默认 fs.rm recursive/force + 重试；注入用于测试） */
  fsRm?: (path: string) => Promise<void>
}

/** 默认执行器：fs.rm recursive+force，maxRetries=5/retryDelay=200ms（Windows 锁文件宽限） */
export function removeTree(path: string): Promise<void> {
  return rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

/**
 * 启动异步清理（W2）：CleanupOld 存在且为绝对路径、≠当前 userData、**不是**当前根的
 * 祖先目录、目录仍存在时 `fs.rm(recursive, force, maxRetries:5, retryDelay:200)`；
 * **仅在删除成功后才**删除 CleanupOld——失败（目录被占用/权限不足等）保留记录并告警，
 * 下次启动自动重试，旧目录不残留。祖先守卫：记录若指向当前根的上层目录（手改注册表
 * 配置异常），删除会连当前数据一起抹掉 → 只消费记录绝不删除。本函数不抛错。
 */
export async function runPendingCleanup(ops: RegistryOps, deps: CleanupDeps): Promise<void> {
  const raw = ops.query(REG_VALUE_CLEANUP_OLD)
  if (raw === null) return
  const old = raw.trim()
  if (old.length === 0) {
    ops.remove(REG_VALUE_CLEANUP_OLD)
    return
  }
  if (!isAbsolute(old)) {
    console.warn(`[aurora] stale user data cleanup skipped (not absolute): ${old}`)
    ops.remove(REG_VALUE_CLEANUP_OLD)
    return
  }
  const normalized = normalize(old)
  if (samePath(normalized, deps.currentUserData)) {
    // 防御：记录与当前根相同（配置异常）时绝不删除正在使用的目录
    console.warn(`[aurora] stale user data cleanup skipped (same as current root): ${normalized}`)
    ops.remove(REG_VALUE_CLEANUP_OLD)
    return
  }
  if (isInside(normalized, deps.currentUserData)) {
    // 防御：记录是当前根的上层目录（如 %APPDATA%\Roaming）——删除会级联抹掉当前数据
    console.warn(`[aurora] stale user data cleanup skipped (ancestor of current root): ${normalized}`)
    ops.remove(REG_VALUE_CLEANUP_OLD)
    return
  }
  if (!isExistingDirectory(normalized)) {
    console.info(`[aurora] old user data already gone: ${normalized}`)
    ops.remove(REG_VALUE_CLEANUP_OLD)
    return
  }
  const fsRm = deps.fsRm ?? removeTree
  try {
    await fsRm(normalized)
  } catch (err) {
    // Rider：删除失败（占用/权限）时**保留** CleanupOld——旧目录仍在，下次启动
    // 自动重试；失败不阻塞启动，告警留待诊断。
    console.warn(
      `[aurora] old user data cleanup failed, will retry next boot (${normalized}): ${(err as Error).message}`
    )
    return
  }
  console.info(`[aurora] old user data removed: ${normalized}`)
  // 仅删除成功后才消费记录
  ops.remove(REG_VALUE_CLEANUP_OLD)
}

/** boot 推导出的全部数据路径（apps 一律以 dataRoot 为基，Plan 7 语义） */
export interface DataPaths {
  /** 默认根 `<userData>/aurora`（userData 自身已由注册表重定位，这里始终等于 dataRoot） */
  defaultRoot: string
  /** 数据根 `<userData>/aurora`（settings/记录库/practice 的基） */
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
 * 纯路径推导（无副作用）：main/index.ts 只把解析后的 `app.getPath('userData')`
 * 交进来，boot wiring 的路径组合因此可在单测里以临时 userData 完整覆盖。
 * userData 的迁移在更早阶段（注册表 → app.setPath）完成，这里不再解析任何指针。
 */
export function deriveDataPaths(userData: string): DataPaths {
  const dataRoot = join(userData, 'aurora')
  return {
    defaultRoot: dataRoot,
    dataRoot,
    cacheDir: join(dataRoot, 'cache'),
    modelsDir: join(dataRoot, 'models'),
    exportsDir: join(dataRoot, 'exports'),
    libraryDir: join(dataRoot, 'library')
  }
}
