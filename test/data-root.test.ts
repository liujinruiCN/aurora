import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REG_KEY,
  REG_VALUE_CLEANUP_OLD,
  REG_VALUE_DATA_ROOT,
  createRegistryOps,
  deriveDataPaths,
  resolveUserDataOverride,
  runPendingCleanup,
  type ExecFileSyncLike,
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

/** 假 execFileSync：捕获 file/argv/options，按注入输出返回或抛错 */
function fakeExec(outcome: string | Error) {
  const calls: {
    file: string
    args: string[]
    options: {
      encoding: 'utf8'
      windowsHide?: boolean
      windowsVerbatimArguments?: boolean
      stdio?: ['ignore', 'pipe', 'ignore']
    }
  }[] = []
  const exec = ((
    file: string,
    args: string[],
    options: {
      encoding: 'utf8'
      windowsHide?: boolean
      windowsVerbatimArguments?: boolean
      stdio?: ['ignore', 'pipe', 'ignore']
    }
  ) => {
    calls.push({ file, args, options })
    if (outcome instanceof Error) throw outcome
    return outcome
  }) as ExecFileSyncLike
  return { exec, calls }
}

const QUERY_OUTPUT = [
  '',
  'HKEY_CURRENT_USER\\Software\\Aurora',
  '    DataRoot    REG_SZ    D:\\AuroraData',
  ''
].join('\r\n')

/** query 走 cmd 单参数：chcp 65001 切 UTF-8 控制台 + reg query（键/值名白名单内常量） */
const QUERY_ARGS = [
  '/d',
  '/s',
  '/c',
  'chcp 65001>nul & reg query "HKCU\\Software\\Aurora" /v DataRoot'
]

describe('createRegistryOps（W1 + Rider X1：cmd+chcp 65001 读回 UTF-8，写删走 reg argv）', () => {
  it('query 经 cmd /d /s /c 单参数执行（chcp 65001 前置），verbatim 选项保证引号原样', () => {
    const { exec, calls } = fakeExec(QUERY_OUTPUT)
    const ops = createRegistryOps({ exec })

    expect(ops.query(REG_VALUE_DATA_ROOT)).toBe('D:\\AuroraData')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.file).toBe('cmd')
    expect(calls[0]?.args).toEqual(QUERY_ARGS)
    // windowsVerbatimArguments：默认 argv 转义会把内嵌引号变 \"，cmd 解析失败；
    // stdio：reg 的 stderr 不继承（缺失值的 ERROR 行不污染日志）
    expect(calls[0]?.options).toEqual({
      encoding: 'utf8',
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  })

  it('query 容忍多余空白/制表符，值内空格原样保留', () => {
    const { exec } = fakeExec('    DataRoot\t\tREG_SZ   E:\\Aurora Data\\root  \r\n')
    const ops = createRegistryOps({ exec })

    expect(ops.query(REG_VALUE_DATA_ROOT)).toBe('E:\\Aurora Data\\root')
  })

  it('query 接受 REG_EXPAND_SZ（手改注册表的展开字符串）', () => {
    const { exec } = fakeExec('    DataRoot    REG_EXPAND_SZ    %USERPROFILE%\\AuroraData\r\n')
    const ops = createRegistryOps({ exec })

    expect(ops.query(REG_VALUE_DATA_ROOT)).toBe('%USERPROFILE%\\AuroraData')
  })

  it('query 输出非法（缺值/非字符串类型/名字不匹配/空）→ null', () => {
    for (const output of [
      '',
      '    DataRoot    REG_SZ    \r\n',
      '    DataRoot    REG_DWORD    0x1\r\n',
      '    CleanupOld    REG_SZ    C:\\old\r\n',
      'garbage line only'
    ]) {
      const { exec } = fakeExec(output)
      expect(createRegistryOps({ exec }).query(REG_VALUE_DATA_ROOT)).toBeNull()
    }
  })

  it('query 执行失败（值缺失时 reg 退出非零）→ null', () => {
    const { exec } = fakeExec(new Error('reg exited with 1'))
    expect(createRegistryOps({ exec }).query(REG_VALUE_DATA_ROOT)).toBeNull()
  })

  it('set 以 argv 数组写 REG_SZ（/f 覆盖），不经 shell 拼接', () => {
    const { exec, calls } = fakeExec('')
    createRegistryOps({ exec }).set(REG_VALUE_DATA_ROOT, 'E:\\Aurora Data')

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
    expect(calls[0]?.options).toEqual({
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  })

  it('set 执行失败仅告警不抛出（迁移主流程不因注册表权限崩溃）', () => {
    const { exec } = fakeExec(new Error('access denied'))
    expect(() =>
      createRegistryOps({ exec }).set(REG_VALUE_CLEANUP_OLD, 'C:\\old')
    ).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('remove 以 argv 数组删除值；失败静默 no-op', () => {
    const ok = fakeExec('')
    createRegistryOps({ exec: ok.exec }).remove(REG_VALUE_CLEANUP_OLD)
    expect(ok.calls[0]?.args).toEqual(['delete', REG_KEY, '/v', 'CleanupOld', '/f'])

    const failing = fakeExec(new Error('missing'))
    expect(() => createRegistryOps({ exec: failing.exec }).remove(REG_VALUE_CLEANUP_OLD)).not.toThrow()
    expect(warn).not.toHaveBeenCalled()
  })

  it('自定义键进入 query 命令串（集成测试用键）；非法键/值名在白名单处拒绝（防注入）', () => {
    const { exec, calls } = fakeExec(QUERY_OUTPUT)
    createRegistryOps({ key: 'HKCU\\Software\\AuroraTestIt', exec }).query(REG_VALUE_DATA_ROOT)
    expect(calls[0]?.args).toEqual([
      '/d',
      '/s',
      '/c',
      'chcp 65001>nul & reg query "HKCU\\Software\\AuroraTestIt" /v DataRoot'
    ])

    expect(() => createRegistryOps({ key: 'HKCU\\Software\\A" & del "x' })).toThrow(
      'invalid registry key'
    )
    expect(() => createRegistryOps({ exec }).query('Data Root" & del x')).toThrow(
      'invalid registry value name'
    )
  })
})

describe.skipIf(process.platform !== 'win32')(
  'createRegistryOps 真实注册表往返（Rider X1：中文路径逐字读回）',
  () => {
    const TEST_KEY = 'HKCU\\Software\\AuroraTestIt'

    it('set 中文路径 → query 逐字相等 → remove 后查询为 null（测试键在 finally 清除）', () => {
      const ops = createRegistryOps({ key: TEST_KEY })
      const value = 'C:\\测试目录\\AuroraData'
      try {
        ops.set(REG_VALUE_DATA_ROOT, value)
        // 同一次真实往返：chcp 65001 下 reg query 的 UTF-8 输出被逐字还原（无乱码）
        expect(ops.query(REG_VALUE_DATA_ROOT)).toBe(value)
        ops.remove(REG_VALUE_DATA_ROOT)
        expect(ops.query(REG_VALUE_DATA_ROOT)).toBeNull()
      } finally {
        try {
          // 值删空后键仍在：整键删除，绝不污染生产键 HKCU\Software\Aurora
          execFileSync('reg', ['delete', TEST_KEY, '/f'], { windowsHide: true })
        } catch {
          // 键可能从未创建（set 失败时由上方断言暴露）
        }
      }
    })
  }
)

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

describe('runPendingCleanup（W2 + Rider X4：fs.rm 重试删除 + 祖先守卫）', () => {
  const current = 'E:/aurora/userData'

  it('CleanupOld 存在且可用 → fs.rm(旧目录) 成功后删除注册表记录', async () => {
    const old = join(root, 'old-user-data')
    await mkdir(old, { recursive: true })
    const events: string[] = []
    const { ops } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: old })
    const fsRm = vi.fn(async (path: string) => {
      events.push(`rm:${path}`)
    })
    const remove = ops.remove
    ops.remove = (name) => {
      events.push(`remove:${name}`)
      remove(name)
    }

    await runPendingCleanup(ops, { currentUserData: current, fsRm })

    expect(fsRm).toHaveBeenCalledTimes(1)
    expect(fsRm).toHaveBeenCalledWith(normalize(old))
    expect(events).toEqual([`rm:${normalize(old)}`, 'remove:CleanupOld'])
    expect(info).toHaveBeenCalledTimes(1)
  })

  it('默认执行器（未注入 fsRm）真实删除目录并消费记录', async () => {
    const old = join(root, 'real-old-user-data')
    await mkdir(join(old, 'cache'), { recursive: true })
    await writeFile(join(old, 'cache', 'a.wav'), 'wav')
    const { ops, calls } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: old })

    await runPendingCleanup(ops, { currentUserData: current })

    expect(existsSync(old)).toBe(false)
    expect(calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
  })

  it('删除失败 → 保留 CleanupOld 并告警（下次启动重试）', async () => {
    const old = join(root, 'locked-user-data')
    await mkdir(old, { recursive: true })
    const { ops, calls } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: old })
    const fsRm = vi.fn(async () => {
      throw new Error('EBUSY: resource busy or locked')
    })

    await runPendingCleanup(ops, { currentUserData: current, fsRm })

    expect(fsRm).toHaveBeenCalledTimes(1)
    // Rider：失败不消费记录——旧目录仍在，留待下次启动重试
    expect(calls).not.toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(info).not.toHaveBeenCalled()
  })

  it('上次失败保留记录 → 下次启动删除成功后才清除（Rider 重试链）', async () => {
    const old = join(root, 'retry-user-data')
    await mkdir(old, { recursive: true })

    // 第一次启动：删除失败 → 记录保留
    const first = fakeOps({ [REG_VALUE_CLEANUP_OLD]: old })
    const failing = vi.fn(async () => {
      throw new Error('locked')
    })
    await runPendingCleanup(first.ops, { currentUserData: current, fsRm: failing })
    expect(first.calls).not.toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)

    // 第二次启动（同一注册表值仍在）：删除成功 → 消费记录
    const second = fakeOps({ [REG_VALUE_CLEANUP_OLD]: old })
    const ok = vi.fn(async () => undefined)
    await runPendingCleanup(second.ops, { currentUserData: current, fsRm: ok })
    expect(ok).toHaveBeenCalledTimes(1)
    expect(second.calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(info).toHaveBeenCalledTimes(1)
  })

  it('旧目录是当前根的祖先（%APPDATA% 级误写）→ 消费记录但绝不删除 + 告警', async () => {
    const roaming = join(root, 'Roaming')
    const currentRoot = join(roaming, 'Aurora')
    await mkdir(currentRoot, { recursive: true })
    const { ops, calls } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: roaming })
    const fsRm = vi.fn(async () => undefined)

    await runPendingCleanup(ops, { currentUserData: currentRoot, fsRm })

    expect(fsRm).not.toHaveBeenCalled()
    expect(calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(existsSync(roaming)).toBe(true)
  })

  it('无 CleanupOld 值 → 无操作', async () => {
    const { ops, calls } = fakeOps()
    const fsRm = vi.fn(async () => undefined)

    await runPendingCleanup(ops, { currentUserData: current, fsRm })

    expect(calls).toEqual([`query:${REG_VALUE_CLEANUP_OLD}`])
    expect(fsRm).not.toHaveBeenCalled()
  })

  it('旧目录与当前 userData 相同（配置异常）→ 绝不删除，仅清记录', async () => {
    const { ops, calls } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: `${current}\\` })
    const fsRm = vi.fn(async () => undefined)

    await runPendingCleanup(ops, { currentUserData: current, fsRm })

    expect(fsRm).not.toHaveBeenCalled()
    expect(calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('非绝对路径 / 目录已不存在 → 不执行删除，消费记录', async () => {
    const relative = fakeOps({ [REG_VALUE_CLEANUP_OLD]: 'relative/old' })
    const fsRm = vi.fn(async () => undefined)
    await runPendingCleanup(relative.ops, { currentUserData: current, fsRm })
    expect(fsRm).not.toHaveBeenCalled()
    expect(relative.calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
    expect(warn).toHaveBeenCalledTimes(1)

    const missing = fakeOps({ [REG_VALUE_CLEANUP_OLD]: join(root, 'already-gone') })
    const fsRmB = vi.fn(async () => undefined)
    await runPendingCleanup(missing.ops, { currentUserData: current, fsRm: fsRmB })
    expect(fsRmB).not.toHaveBeenCalled()
    expect(missing.calls).toContain(`remove:${REG_VALUE_CLEANUP_OLD}`)
  })

  it('空值 → 消费记录，不执行删除', async () => {
    const { ops, calls } = fakeOps({ [REG_VALUE_CLEANUP_OLD]: ' ' })
    const fsRm = vi.fn(async () => undefined)

    await runPendingCleanup(ops, { currentUserData: current, fsRm })

    expect(fsRm).not.toHaveBeenCalled()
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
