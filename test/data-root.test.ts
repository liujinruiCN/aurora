import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import type { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REG_KEY,
  REG_VALUE_CLEANUP_OLD,
  REG_VALUE_DATA_ROOT,
  createRegistryOps,
  deriveDataPaths,
  resolveUserDataOverride,
  runPendingCleanup,
  type RegistryOps
} from '../src/main/services/data-root'

let root: string
let warn: ReturnType<typeof vi.spyOn>
let info: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aurora-dataroot-'))
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  info = vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(async () => {
  warn.mockRestore()
  info.mockRestore()
  await rm(root, { recursive: true, force: true })
})

/** 假注册表端口：记录调用序，值表可注入 */
function fakeOps(values: Record<string, string | null> = {}) {
  const calls: string[] = []
  const ops: RegistryOps = {
    query(name) {
      calls.push(`query:${name}`)
      return values[name] ?? null
    },
    set(name, value) {
      calls.push(`set:${name}:${value}`)
    },
    remove(name) {
      calls.push(`remove:${name}`)
    }
  }
  return { ops, calls }
}

/** 假 execFileSync：捕获 argv/options，按注入输出返回或抛错 */
function fakeExec(outcome: string | Error) {
  const calls: { file: string; args: string[]; options: unknown }[] = []
  const exec = ((
    file: string,
    args: string[],
    options: { encoding: string; windowsHide: boolean }
  ) => {
    calls.push({ file, args, options })
    if (outcome instanceof Error) throw outcome
    return outcome
  }) as unknown as typeof execFileSync
  return { exec, calls }
}

const QUERY_OUTPUT = [
  '',
  'HKEY_CURRENT_USER\\Software\\Aurora',
  '    DataRoot    REG_SZ    D:\\AuroraData',
  ''
].join('\r\n')

describe('createRegistryOps（W1：reg.exe argv 数组，窗口隐藏）', () => {
  it('query 以 argv 数组调用 reg query 并解析 REG_SZ 值（CRLF 输出）', () => {
    const { exec, calls } = fakeExec(QUERY_OUTPUT)
    const ops = createRegistryOps(exec)

    expect(ops.query(REG_VALUE_DATA_ROOT)).toBe('D:\\AuroraData')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.file).toBe('reg')
    expect(calls[0]?.args).toEqual(['query', REG_KEY, '/v', 'DataRoot'])
    expect(calls[0]?.options).toEqual({ encoding: 'utf8', windowsHide: true })
  })

  it('query 容忍多余空白/制表符，值内空格原样保留', () => {
    const { exec } = fakeExec('    DataRoot\t\tREG_SZ   E:\\Aurora Data\\root  \r\n')
    const ops = createRegistryOps(exec)

    expect(ops.query(REG_VALUE_DATA_ROOT)).toBe('E:\\Aurora Data\\root')
  })

  it('query 输出非法（缺值/非 REG_SZ/名字不匹配/空）→ null', () => {
    for (const output of [
      '',
      '    DataRoot    REG_SZ    \r\n',
      '    DataRoot    REG_DWORD    0x1\r\n',
      '    CleanupOld    REG_SZ    C:\\old\r\n',
      'garbage line only'
    ]) {
      const { exec } = fakeExec(output)
      expect(createRegistryOps(exec).query(REG_VALUE_DATA_ROOT)).toBeNull()
    }
  })

  it('query 执行失败（值缺失时 reg 退出非零）→ null', () => {
    const { exec } = fakeExec(new Error('reg exited with 1'))
    expect(createRegistryOps(exec).query(REG_VALUE_DATA_ROOT)).toBeNull()
  })

  it('set 以 argv 数组写 REG_SZ（/f 覆盖）', () => {
    const { exec, calls } = fakeExec('')
    createRegistryOps(exec).set(REG_VALUE_DATA_ROOT, 'E:\\Aurora Data')

    expect(calls[0]?.file).toBe('reg')
    expect(calls[0]?.args).toEqual([
      'add',
      REG_KEY,
      '/v',
      'DataRoot',
      '/t',
      'REG_SZ',
      '/d',
      'E:\\Aurora Data',
      '/f'
    ])
    expect(calls[0]?.options).toEqual({ encoding: 'utf8', windowsHide: true })
  })

  it('set 执行失败仅告警不抛出（迁移主流程不因注册表权限崩溃）', () => {
    const { exec } = fakeExec(new Error('access denied'))
    expect(() => createRegistryOps(exec).set(REG_VALUE_CLEANUP_OLD, 'C:\\old')).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('remove 以 argv 数组删除值；失败静默 no-op', () => {
    const ok = fakeExec('')
    createRegistryOps(ok.exec).remove(REG_VALUE_CLEANUP_OLD)
    expect(ok.calls[0]?.args).toEqual(['delete', REG_KEY, '/v', 'CleanupOld', '/f'])

    const failing = fakeExec(new Error('missing'))
    expect(() => createRegistryOps(failing.exec).remove(REG_VALUE_CLEANUP_OLD)).not.toThrow()
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('resolveUserDataOverride（W1：注册表 DataRoot → userData）', () => {
  it('无注册表值 → null（回退默认 userData，不告警）', () => {
    const { ops } = fakeOps()
    expect(resolveUserDataOverride(join(root, 'default'), ops)).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })

  it('有效值（绝对路径 + 存在目录）→ 规范化路径', async () => {
    const target = join(root, 'moved-user-data')
    await mkdir(target, { recursive: true })
    const { ops } = fakeOps({ [REG_VALUE_DATA_ROOT]: `  ${target}  ` })

    expect(resolveUserDataOverride(join(root, 'default'), ops)).toBe(normalize(target))
    expect(warn).not.toHaveBeenCalled()
  })

  it('目标缺失 / 是文件 → null + console.warn', async () => {
    const missing = join(root, 'gone')
    const { ops } = fakeOps({ [REG_VALUE_DATA_ROOT]: missing })
    expect(resolveUserDataOverride(join(root, 'default'), ops)).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)

    const file = join(root, 'plain.txt')
    await writeFile(file, 'x')
    const second = fakeOps({ [REG_VALUE_DATA_ROOT]: file })
    expect(resolveUserDataOverride(join(root, 'default'), second.ops)).toBeNull()
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('相对路径 → null + console.warn（启动 CWD 会漂移，不能信任）', () => {
    const { ops } = fakeOps({ [REG_VALUE_DATA_ROOT]: 'relative/user-data' })
    expect(resolveUserDataOverride(join(root, 'default'), ops)).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('空值 → null（无告警，视为未设置）', () => {
    const { ops } = fakeOps({ [REG_VALUE_DATA_ROOT]: '   ' })
    expect(resolveUserDataOverride(join(root, 'default'), ops)).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })

  it('与默认 userData 相同（含尾分隔符差异）→ null，不做无意义 setPath', async () => {
    const def = join(root, 'default-user-data')
    await mkdir(def, { recursive: true })
    const same = fakeOps({ [REG_VALUE_DATA_ROOT]: `${def}\\` })
    expect(resolveUserDataOverride(def, same.ops)).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform !== 'win32')('Windows 大小写差异同样视为默认值', async () => {
    const def = join(root, 'Default-UserData')
    await mkdir(def, { recursive: true })
    const same = fakeOps({ [REG_VALUE_DATA_ROOT]: def.toUpperCase() })
    expect(resolveUserDataOverride(def, same.ops)).toBeNull()
  })
})

describe('runPendingCleanup（W2：重启后异步清理旧 userData）', () => {
  const current = 'E:/aurora/userData'

  it('CleanupOld 存在且可用 → cmd /c rmdir /s /q 旧目录，随后删除注册表记录', async () => {
    const old = join(root, 'old-user-data')
    await mkdir(old, { recursive: true })
    const events: string[] = []
    const { ops } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: old })
    const spawn = vi.fn(async (command: string, args: string[]) => {
      events.push(`spawn:${command}:${args.join(' ')}`)
    })
    const remove = ops.remove
    ops.remove = (name) => {
      events.push(`remove:${name}`)
      remove(name)
    }

    await runPendingCleanup(ops, { currentUserData: current, spawn })

    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledWith('cmd', ['/c', 'rmdir', '/s', '/q', normalize(old)])
    expect(events).toEqual([
      `spawn:cmd:/c rmdir /s /q ${normalize(old)}`,
      'remove:CleanupOld'
    ])
    expect(info).toHaveBeenCalledTimes(1)
  })

  it('清理失败（rmdir 拒绝）→ 保留 CleanupOld 并告警（下次启动重试）', async () => {
    const old = join(root, 'locked-user-data')
    await mkdir(old, { recursive: true })
    const { ops, calls } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: old })
    const spawn = vi.fn(async () => {
      throw new Error('rmdir boom')
    })

    await runPendingCleanup(ops, { currentUserData: current, spawn })

    expect(spawn).toHaveBeenCalledTimes(1)
    // Rider（v0.1.2）：非 0 退出不消费记录——旧目录仍在，留待下次启动重试
    expect(calls).not.toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(info).not.toHaveBeenCalled()
  })

  it('上次失败保留记录 → 下次启动 rmdir 成功后才清除（Rider 重试链）', async () => {
    const old = join(root, 'retry-user-data')
    await mkdir(old, { recursive: true })

    // 第一次启动：rmdir 失败 → 记录保留
    const first = fakeOps({ [REG_VALUE_CLEANUP_OLD]: old })
    const failing = vi.fn(async () => {
      throw new Error('rmdir busy')
    })
    await runPendingCleanup(first.ops, { currentUserData: current, spawn: failing })
    expect(first.calls).not.toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)

    // 第二次启动（同一注册表值仍在）：rmdir 成功 → 消费记录
    const second = fakeOps({ [REG_VALUE_CLEANUP_OLD]: old })
    const ok = vi.fn(async () => undefined)
    await runPendingCleanup(second.ops, { currentUserData: current, spawn: ok })
    expect(ok).toHaveBeenCalledTimes(1)
    expect(second.calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledTimes(1)
  })

  it('skip（AURORA_USER_DATA 钩子）→ 完全不读注册表', async () => {
    const { ops, calls } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: join(root, 'old') })
    const spawn = vi.fn(async () => undefined)

    await runPendingCleanup(ops, { currentUserData: current, skip: true, spawn })

    expect(calls).toEqual([])
    expect(spawn).not.toHaveBeenCalled()
  })

  it('无 CleanupOld 值 → 无操作', async () => {
    const { ops, calls } = fakeOps()
    const spawn = vi.fn(async () => undefined)

    await runPendingCleanup(ops, { currentUserData: current, spawn })

    expect(calls).toEqual([`query:${REG_VALUE_CLEANUP_OLD}`])
    expect(spawn).not.toHaveBeenCalled()
  })

  it('旧目录与当前 userData 相同（配置异常）→ 绝不删除，仅清记录', async () => {
    const { ops, calls } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: `${current}\\` })
    const spawn = vi.fn(async () => undefined)

    await runPendingCleanup(ops, { currentUserData: current, spawn })

    expect(spawn).not.toHaveBeenCalled()
    expect(calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
  })

  it('非绝对路径 / 目录已不存在 → 不执行 rmdir，消费记录', async () => {
    const relative = fakeOps({ [REG_VALUE_CLEANUP_OLD]: 'relative/old' })
    const spawnA = vi.fn(async () => undefined)
    await runPendingCleanup(relative.ops, { currentUserData: current, spawn: spawnA })
    expect(spawnA).not.toHaveBeenCalled()
    expect(relative.calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
    expect(warn).toHaveBeenCalledTimes(1)

    const missing = fakeOps({ [REG_VALUE_CLEANUP_OLD]: join(root, 'already-gone') })
    const spawnB = vi.fn(async () => undefined)
    await runPendingCleanup(missing.ops, { currentUserData: current, spawn: spawnB })
    expect(spawnB).not.toHaveBeenCalled()
    expect(missing.calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
  })

  it('空值 → 消费记录，不执行 rmdir', async () => {
    const { ops, calls } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: ' ' })
    const spawn = vi.fn(async () => undefined)

    await runPendingCleanup(ops, { currentUserData: current, spawn })

    expect(spawn).not.toHaveBeenCalled()
    expect(calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
  })
})

describe('deriveDataPaths（boot 路径推导，注册表重定位后无指针）', () => {
  it('全部路径以 <userData>/aurora 为基（cache 归属数据根，Ruling V1）', () => {
    const userData = join(root, 'userData')
    const dataRoot = join(userData, 'aurora')

    expect(deriveDataPaths(userData)).toEqual({
      defaultRoot: dataRoot,
      dataRoot,
      cacheDir: join(dataRoot, 'cache'),
      modelsDir: join(dataRoot, 'models'),
      exportsDir: join(dataRoot, 'exports'),
      libraryDir: join(dataRoot, 'library')
    })
  })
})
