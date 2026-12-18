import { execFile, execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { isAbsolute, join, normalize, resolve } from 'node:path'

/**
 * 用户数据位置（Plan 7 R / Rulings W1+W2——取代旧的指针文件方案）：
 * - 位置记录在 `HKCU\Software\Aurora`：`DataRoot`（REG_SZ，新 userData 根）与
 *   `CleanupOld`（REG_SZ，迁移前的旧 userData，下次启动清理）。
 * - 启动最早期（app ready 之前）读 `DataRoot` 并 `app.setPath('userData', 值)`：
 *   迁移后默认目录不留任何文件，仅注册表保留一条位置记录（唯一的系统集成）。
 * - 校验：绝对路径 + 目标存在且是目录；缺失/非法值 → 忽略并回退默认 userData
 *   （非法但已设置的值 console.warn，指针文件时代用户可自诊断）。
 * - 迁移：复制整个 userData 树 → 写 DataRoot → 写 CleanupOld → 重启；下次启动在新根
 *   运行时异步 `rmdir /s /q` 清理旧目录（重启后旧 profile 的锁文件自然释放），rmdir
 *   成功（exit 0）后才删除 CleanupOld；失败保留记录（告警），下次启动自动重试。
 *   任何失败都不得先写注册表（复制成功是写入的前置）。
 * - AURORA_USER_DATA（dev/e2e）优先且完全跳过注册表：本模块的函数在测试中一律注入
 *   假 exec/spawn，绝不触碰真实 HKCU。
 */

export const REG_KEY = 'HKCU\\Software\\Aurora'
export const REG_VALUE_DATA_ROOT = 'DataRoot'
export const REG_VALUE_CLEANUP_OLD = 'CleanupOld'

/** 注册表读写端口（生产 = createRegistryOps；测试注入假实现，绝不触碰真实 HKCU） */
export interface RegistryOps {
  /** 读 REG_SZ 值；缺失/读取失败/输出不可解析 → null */
  query(name: string): string | null
  /** 写 REG_SZ 值（建键 + /f 覆盖）；失败仅告警，不抛出 */
  set(name: string, value: string): void
  /** 删除值；缺失/失败均静默（no-op） */
  remove(name: string): void
}

/** `reg query` 成功输出里的值行：`    DataRoot    REG_SZ    D:\Aurora`（空白容忍） */
function parseRegValue(output: string, name: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\S+)\s+REG_SZ\s+(.*)$/.exec(line)
    if (match === null) continue
    if (match[1]?.toLowerCase() !== name.toLowerCase()) continue
    const value = match[2]?.trim() ?? ''
    return value.length > 0 ? value : null
  }
  return null
}

/**
 * reg.exe 后端（参数一律 argv 数组，避免 shell 拼接；windowsHide 防黑框）。
 * query 失败 → null；set/remove 失败 → 告警/no-op（迁移主流程不因注册表权限崩溃）。
 */
export function createRegistryOps(exec: typeof execFileSync = execFileSync): RegistryOps {
  const run = (args: string[]): string | null => {
    try {
      const out = exec('reg', args, { encoding: 'utf8', windowsHide: true })
      return typeof out === 'string' ? out : String(out)
    } catch {
      return null
    }
  }
  return {
    query(name) {
      const out = run(['query', REG_KEY, '/v', name])
      return out === null ? null : parseRegValue(out, name)
    },
    set(name, value) {
      const out = run(['add', REG_KEY, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'])
      if (out === null) console.warn(`[aurora] registry write failed: ${REG_KEY}\\${name}`)
    },
    remove(name) {
      run(['delete', REG_KEY, '/v', name, '/f'])
    }
  }
}

/** 路径比较口径：Windows 大小写不敏感（resolve 消除尾分隔符/相对段） */
function samePath(a: string, b: string): boolean {
  const left = resolve(a)
  const right = resolve(b)
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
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
  /** 当前（新）userData：待清理目录与它相同时绝不删除 */
  currentUserData: string
  /** AURORA_USER_DATA 钩子场景整体跳过（由调用方传入，便于测试） */
  skip?: boolean
  /** 异步执行器（默认 execFile('cmd', ...)，不 detached；resolve 视同 exit 0，reject 视为失败） */
  spawn?: (command: string, args: string[]) => Promise<void>
}

/** 默认执行器：cmd /c rmdir /s /q（非 detached；exit 0 resolve，非 0/启动失败 reject） */
export function spawnRmdir(command: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    execFile(command, args, { windowsHide: true }, (err) => {
      if (err) reject(err)
      else resolvePromise()
    })
  })
}

/**
 * 启动异步清理（W2）：CleanupOld 存在且为绝对路径、≠当前 userData、目录仍存在时
 * `cmd /c rmdir /s /q <old>`；**仅在 rmdir 成功（exit 0）后**删除 CleanupOld——失败
 * （目录被占用/权限不足等）保留记录并告警，下次启动自动重试，旧目录不残留。skip
 * （AURORA_USER_DATA）时完全不读注册表。本函数不抛错。
 */
export async function runPendingCleanup(ops: RegistryOps, deps: CleanupDeps): Promise<void> {
  if (deps.skip === true) return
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
    ops.remove(REG_VALUE_CLEANUP_OLD)
    return
  }
  if (!isExistingDirectory(normalized)) {
    console.info(`[aurora] old user data already gone: ${normalized}`)
    ops.remove(REG_VALUE_CLEANUP_OLD)
    return
  }
  const spawn = deps.spawn ?? spawnRmdir
  try {
    await spawn('cmd', ['/c', 'rmdir', '/s', '/q', normalized])
  } catch (err) {
    // Rider：rmdir 非 0 退出/执行失败时**保留** CleanupOld——旧目录仍在，下次启动
    // 自动重试；失败不阻塞启动，告警留待诊断。
    console.warn(
      `[aurora] old user data cleanup failed, will retry next boot (${normalized}): ${(err as Error).message}`
    )
    return
  }
  console.info(`[aurora] old user data removed: ${normalized}`)
  // 仅 rmdir 成功（exit 0）后才消费记录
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
