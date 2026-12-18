import { describe, expect, it, vi } from 'vitest'
import {
  bindAppPaths,
  bindAppRelaunch,
  bindCache,
  bindDialog,
  bindLibraryQueries,
  bindLibraryUpdate,
  bindMedia,
  bindModels,
  bindRecognition,
  bindRecognitionReveal,
  bindSettings,
  bindSettingsMigrate,
  bindToolbox,
  bindTts,
  bindWeek,
  bindWindow
} from '../src/main/ipc'
import { createCacheService } from '../src/main/services/cache'
import { REG_VALUE_CLEANUP_OLD, REG_VALUE_DATA_ROOT, type RegistryOps } from '../src/main/services/data-root'
import { migrateDirectory, type UserDataMigrationInput } from '../src/main/services/migrate'
import { createSettingsService } from '../src/main/services/settings'
import type { LibraryService } from '../src/main/services/library'
import type { RecognitionService } from '../src/main/services/recognition'
import type { ToolboxService } from '../src/main/services/toolbox'
import type { TtsService } from '../src/main/services/tts'
import type { DownloadProgress } from '../src/main/services/models'
import { IPC, type AppPaths } from '../src/shared/ipc'
import type { AppSettings, DeepPartial } from '../src/shared/settings'
import type { ModelId, ModelStatus } from '../src/shared/models'
import type { RecognitionOptions } from '../src/shared/recognition'
import type { MediaInfo, PcmResult, PeaksResult } from '../src/shared/media'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fakeIpc() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    handle(channel: string, fn: (...args: unknown[]) => unknown) {
      handlers.set(channel, fn)
    },
    invoke(channel: string, ...args: unknown[]) {
      const h = handlers.get(channel)
      if (!h) throw new Error(`no handler for ${channel}`)
      // 与 Electron ipcMain.handle 语义一致：handler 同步抛错 → invoke 返回 rejected promise
      return Promise.resolve().then(() => h({}, ...args))
    }
  }
}

describe('bindSettings', () => {
  it('注册 get/patch 并经 ipc 往返', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-'))
    try {
      const ipc = fakeIpc()
      bindSettings(ipc, createSettingsService(dir))
      const init = (await ipc.invoke(IPC.settingsGet)) as { theme: string }
      expect(init.theme).toBe('dark')
      const patched = (await ipc.invoke(IPC.settingsPatch, { theme: 'light' })) as { theme: string }
      expect(patched.theme).toBe('light')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('patch 成功后广播 settings:changed 完整快照（Plan 6 T9）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-'))
    try {
      const ipc = fakeIpc()
      const broadcast = vi.fn()
      bindSettings(ipc, createSettingsService(dir), { broadcast })
      await ipc.invoke(IPC.settingsPatch, { onboardingDone: true })
      expect(broadcast).toHaveBeenCalledTimes(1)
      const [channel, payload] = broadcast.mock.calls[0] as [string, { onboardingDone: boolean }]
      expect(channel).toBe(IPC.settingsChanged)
      expect(payload.onboardingDone).toBe(true)
      // get 不广播（读路径无副作用）
      await ipc.invoke(IPC.settingsGet)
      expect(broadcast).toHaveBeenCalledTimes(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('patch 失败不广播', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-'))
    try {
      const ipc = fakeIpc()
      const broadcast = vi.fn()
      const svc = createSettingsService(dir)
      vi.spyOn(svc, 'patch').mockRejectedValueOnce(new Error('EACCES'))
      bindSettings(ipc, svc, { broadcast })
      await expect(ipc.invoke(IPC.settingsPatch, { theme: 'light' })).rejects.toThrow('EACCES')
      expect(broadcast).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('bindSettingsMigrate（Plan 6 T6 存储目录迁移）', () => {
  const currentDirs = {
    models: 'D:/aurora/models',
    exports: 'D:/aurora/exports'
  } as const

  /** dialog 桩：取消返回空，选中返回目标路径 */
  function fakeMigrateDialog(target: string | null) {
    return {
      showOpenDialog: vi.fn(async () =>
        target === null
          ? { canceled: true, filePaths: [] as string[] }
          : { canceled: false, filePaths: [target] }
      )
    }
  }

  /** settings 桩：仅关心 patch；复制必须先于 patch（copy completes BEFORE settings write） */
  function fakeMigrateSettings(order: string[]) {
    return {
      patch: vi.fn(async (partial: DeepPartial<AppSettings>): Promise<AppSettings> => {
        order.push('patch')
        return partial as AppSettings
      })
    }
  }

  it('kind 非法时拒绝且不打开对话框', async () => {
    const ipc = fakeIpc()
    const dialog = fakeMigrateDialog('D:/next')
    const settings = fakeMigrateSettings([])
    const migrate = vi.fn(async () => 1)
    bindSettingsMigrate(ipc, { settings, dialog, currentDirs, migrate })

    for (const payload of [{ kind: 'cache' }, { kind: 'dataRoot' }, { kind: 42 }, {}, null]) {
      await expect(ipc.invoke(IPC.settingsMigrate, payload)).rejects.toThrow('invalid storage kind')
    }
    expect(dialog.showOpenDialog).not.toHaveBeenCalled()
    expect(migrate).not.toHaveBeenCalled()
    expect(settings.patch).not.toHaveBeenCalled()
  })

  it('取消对话框返回 {canceled:true}，不复制也不写 settings', async () => {
    const ipc = fakeIpc()
    const dialog = fakeMigrateDialog(null)
    const settings = fakeMigrateSettings([])
    const migrate = vi.fn(async () => 1)
    bindSettingsMigrate(ipc, { settings, dialog, currentDirs, migrate })

    await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'models' })).resolves.toEqual({
      canceled: true
    })
    expect(migrate).not.toHaveBeenCalled()
    expect(settings.patch).not.toHaveBeenCalled()
  })

  it('models 迁移：复制完成后才 patch storage.modelsDir，返回 needRestart/target', async () => {
    const ipc = fakeIpc()
    const order: string[] = []
    const target = 'E:/aurora/models'
    const dialog = fakeMigrateDialog(target)
    const settings = fakeMigrateSettings(order)
    const migrate = vi.fn(async (current: string, to: string) => {
      order.push('copy')
      expect(current).toBe(currentDirs.models)
      expect(to).toBe(target)
      return 3
    })
    bindSettingsMigrate(ipc, { settings, dialog, currentDirs, migrate })

    await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'models' })).resolves.toEqual({
      canceled: false,
      needRestart: true,
      target,
      copiedFiles: 3
    })
    expect(order).toEqual(['copy', 'patch'])
    expect(settings.patch).toHaveBeenCalledWith({ storage: { modelsDir: target } })
    expect(dialog.showOpenDialog).toHaveBeenCalledWith({ properties: ['openDirectory'] })
  })

  it('exports 迁移写入 storage.exportsDir', async () => {
    const ipc = fakeIpc()
    const order: string[] = []
    const target = 'E:/aurora/exports'
    const dialog = fakeMigrateDialog(target)
    const settings = fakeMigrateSettings(order)
    const migrate = vi.fn(async (current: string) => {
      order.push('copy')
      expect(current).toBe(currentDirs.exports)
      return 0
    })
    bindSettingsMigrate(ipc, { settings, dialog, currentDirs, migrate })

    await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'exports' })).resolves.toEqual({
      canceled: false,
      needRestart: true,
      target,
      copiedFiles: 0
    })
    expect(order).toEqual(['copy', 'patch'])
    expect(settings.patch).toHaveBeenCalledWith({ storage: { exportsDir: target } })
  })

  it('复制失败时拒绝且不写 settings（settings 只在 copy 成功后落盘）', async () => {
    const ipc = fakeIpc()
    const dialog = fakeMigrateDialog('E:/aurora/models')
    const settings = fakeMigrateSettings([])
    const migrate = vi.fn(async () => {
      throw new Error('target directory must be empty')
    })
    bindSettingsMigrate(ipc, { settings, dialog, currentDirs, migrate })

    await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'models' })).rejects.toThrow(
      'target directory must be empty'
    )
    expect(settings.patch).not.toHaveBeenCalled()
  })

  it('复制成功后 patch 失败：拒绝但保留目标文件、settings 不落盘（文档化保留策略）', async () => {
    const root = await mkdtemp(join(tmpdir(), 'aurora-ipc-migrate-'))
    try {
      const source = join(root, 'source')
      const target = join(root, 'target')
      await mkdir(source, { recursive: true })
      await mkdir(target, { recursive: true })
      await writeFile(join(source, 'a.bin'), 'aurora', 'utf8')

      const ipc = fakeIpc()
      const dialog = fakeMigrateDialog(target)
      // 真实 settings 服务 + patch 注入为「拒绝」：复制成功后写 settings 失败
      const settings = createSettingsService(join(root, 'userData'))
      const patch = vi
        .spyOn(settings, 'patch')
        .mockRejectedValueOnce(new Error('EACCES: settings.json'))
      // 真实 migrateDirectory：复制必须先于 patch，且完整落入目标目录
      bindSettingsMigrate(ipc, {
        settings,
        dialog,
        currentDirs: { models: source, exports: join(root, 'exports') },
        migrate: migrateDirectory
      })

      await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'models' })).rejects.toThrow(
        'EACCES: settings.json'
      )
      expect(patch).toHaveBeenCalledTimes(1)
      expect(patch).toHaveBeenCalledWith({ storage: { modelsDir: target } })
      // 保留现场优先：patch 失败不回滚目标，已复制文件仍在（可重启后手动恢复）
      expect(await readFile(join(target, 'a.bin'), 'utf8')).toBe('aurora')
      // settings 未被持久化：真实服务仍返回默认值，磁盘上从未写入 settings.json
      expect((await settings.get()).storage.modelsDir).toBeNull()
      await expect(readFile(join(root, 'userData', 'settings.json'), 'utf8')).rejects.toThrow()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('bindSettingsMigrate kind=userData（Plan 7 R 整树迁移 + 注册表位置记录）', () => {
  const currentDirs = {
    models: 'D:/userData/aurora/models',
    exports: 'D:/userData/aurora/exports'
  } as const
  const context = { currentUserData: 'D:/userData' }

  function fakeDialog(target: string | null) {
    return {
      showOpenDialog: vi.fn(async () =>
        target === null
          ? { canceled: true, filePaths: [] as string[] }
          : { canceled: false, filePaths: [target] }
      )
    }
  }

  function fakeSettings(order: string[]) {
    return {
      patch: vi.fn(async (partial: DeepPartial<AppSettings>): Promise<AppSettings> => {
        order.push('patch')
        return partial as AppSettings
      })
    }
  }

  /** 注册表桩：记录调用序（set/remove）并保存写入值（绝不触碰真实 HKCU） */
  function fakeRegistry(order: string[]) {
    const values: Record<string, string> = {}
    const ops: RegistryOps = {
      query: () => null,
      set(name, value) {
        order.push(`set:${name}`)
        values[name] = value
      },
      remove(name) {
        order.push(`remove:${name}`)
      }
    }
    return { ops, values }
  }

  it('整树复制成功后写注册表：DataRoot 先、CleanupOld 后；不 patch settings', async () => {
    const ipc = fakeIpc()
    const order: string[] = []
    const target = 'E:/aurora-user-data'
    const dialog = fakeDialog(target)
    const settings = fakeSettings(order)
    const migrateUserData = vi.fn(async (input: UserDataMigrationInput) => {
      order.push('copy')
      expect(input).toEqual({ currentUserData: context.currentUserData, target })
      return { filesCopied: 7 }
    })
    const registry = fakeRegistry(order)
    bindSettingsMigrate(ipc, {
      settings,
      dialog,
      currentDirs,
      userData: context,
      registry: registry.ops,
      migrateUserData
    })

    await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'userData' })).resolves.toEqual({
      canceled: false,
      needRestart: true,
      target,
      copiedFiles: 7
    })
    // 顺序（W2）：copy → set DataRoot → set CleanupOld；settings 永不写（位置以注册表为准）
    expect(order).toEqual(['copy', `set:${REG_VALUE_DATA_ROOT}`, `set:${REG_VALUE_CLEANUP_OLD}`])
    expect(registry.values).toEqual({
      [REG_VALUE_DATA_ROOT]: target,
      [REG_VALUE_CLEANUP_OLD]: context.currentUserData
    })
    expect(settings.patch).not.toHaveBeenCalled()
    expect(dialog.showOpenDialog).toHaveBeenCalledWith({ properties: ['openDirectory'] })
  })

  it('复制失败：不写注册表、不 patch settings（注册表只在复制成功后落盘）', async () => {
    const ipc = fakeIpc()
    const order: string[] = []
    const dialog = fakeDialog('E:/aurora-user-data')
    const settings = fakeSettings(order)
    const registry = fakeRegistry(order)
    const migrateUserData = vi.fn(async () => {
      throw new Error('target directory must be empty')
    })
    bindSettingsMigrate(ipc, {
      settings,
      dialog,
      currentDirs,
      userData: context,
      registry: registry.ops,
      migrateUserData
    })

    await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'userData' })).rejects.toThrow(
      'target directory must be empty'
    )
    expect(order).toEqual([])
    expect(settings.patch).not.toHaveBeenCalled()
  })

  it('kind=userData 缺上下文时拒绝且不打开对话框（dev/e2e 注册表停用路径）', async () => {
    const ipc = fakeIpc()
    const dialog = fakeDialog('E:/aurora-user-data')
    const settings = fakeSettings([])
    bindSettingsMigrate(ipc, { settings, dialog, currentDirs })

    await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'userData' })).rejects.toThrow(
      'user data migration unavailable'
    )
    expect(dialog.showOpenDialog).not.toHaveBeenCalled()
    expect(settings.patch).not.toHaveBeenCalled()
  })

  it('注册表写失败（ops no-op）不做补偿删除：复制已完成，目标保留现场', async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'aurora-ipc-userdata-'))
    try {
      const userData = join(tmpRoot, 'userData')
      const target = join(tmpRoot, 'new-user-data')
      await mkdir(join(userData, 'aurora'), { recursive: true })
      await writeFile(join(userData, 'aurora', 'settings.json'), '{}', 'utf8')

      const ipc = fakeIpc()
      const dialog = fakeDialog(target)
      const settings = fakeSettings([])
      // set 抛错不会被调用方捕获吗？RegistryOps 契约是 no-op——这里验证 binder 不额外补偿删除
      const registry: RegistryOps = {
        query: () => null,
        set: () => undefined,
        remove: () => undefined
      }
      bindSettingsMigrate(ipc, {
        settings,
        dialog,
        currentDirs,
        userData: { currentUserData: userData },
        registry
      })

      await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'userData' })).resolves.toEqual({
        canceled: false,
        needRestart: true,
        target,
        copiedFiles: 1
      })
      expect(await readFile(join(target, 'aurora', 'settings.json'), 'utf8')).toBe('{}')
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('迁移全链路（真实整树复制 + 假注册表）：目标树完整、注册表记录新旧位置、无指针文件', async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'aurora-ipc-boot-'))
    try {
      const userData = join(tmpRoot, 'userData')
      const target = join(tmpRoot, 'moved-user-data')
      await mkdir(join(userData, 'aurora'), { recursive: true })
      await mkdir(join(userData, 'cache', 'tts'), { recursive: true })
      await writeFile(join(userData, 'aurora', 'settings.json'), '{}', 'utf8')
      // 旧缓存位于 userData 根：整树复制天然涵盖（不再有并入特例）
      await writeFile(join(userData, 'cache', 'tts', 'c.wav'), 'wav', 'utf8')

      const ipc = fakeIpc()
      const dialog = fakeDialog(target)
      const settings = fakeSettings([])
      const registry = fakeRegistry([])
      // migrateUserData 缺省 = 生产实现
      bindSettingsMigrate(ipc, {
        settings,
        dialog,
        currentDirs,
        userData: { currentUserData: userData },
        registry: registry.ops
      })

      await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'userData' })).resolves.toEqual({
        canceled: false,
        needRestart: true,
        target,
        copiedFiles: 2
      })
      expect(await readFile(join(target, 'aurora', 'settings.json'), 'utf8')).toBe('{}')
      expect(await readFile(join(target, 'cache', 'tts', 'c.wav'), 'utf8')).toBe('wav')
      expect(registry.values).toEqual({
        [REG_VALUE_DATA_ROOT]: target,
        [REG_VALUE_CLEANUP_OLD]: userData
      })
      // 复制而非移动：旧树保留（由下次启动的 CleanupOld 清理）
      expect(await readFile(join(userData, 'aurora', 'settings.json'), 'utf8')).toBe('{}')
      // 指针文件方案已删除：任何层级都不应再出现 data-root.json
      await expect(readFile(join(userData, 'data-root.json'), 'utf8')).rejects.toThrow()
      await expect(readFile(join(userData, 'aurora', 'data-root.json'), 'utf8')).rejects.toThrow()
      await expect(readFile(join(target, 'data-root.json'), 'utf8')).rejects.toThrow()
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('复制“成功”但目标无任何文件（注入 no-op 迁移）→ 拒绝、注册表零调用', async () => {
    const ipc = fakeIpc()
    const order: string[] = []
    const dialog = fakeDialog('E:/aurora-user-data')
    const settings = fakeSettings(order)
    const registry = fakeRegistry(order)
    // 目标落盘空无一物：迁移层抽查拒绝（服务级细节见 migrate.test.ts）
    const migrateUserData = vi.fn(async () => {
      throw new Error('user data copy verification failed (no files copied to target)')
    })
    bindSettingsMigrate(ipc, {
      settings,
      dialog,
      currentDirs,
      userData: context,
      registry: registry.ops,
      migrateUserData
    })

    await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'userData' })).rejects.toThrow(
      'user data copy verification failed'
    )
    expect(order).toEqual([])
  })

  it('仅有 Chromium 根文件（无 aurora/）的 userData 也视为有效（Rider：目标文件计数 > 0）', async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'aurora-ipc-sanity-'))
    try {
      const userData = join(tmpRoot, 'userData')
      const target = join(tmpRoot, 'new-user-data')
      await mkdir(userData, { recursive: true })
      await writeFile(join(userData, 'Preferences'), '{}', 'utf8')

      const ipc = fakeIpc()
      const dialog = fakeDialog(target)
      const settings = fakeSettings([])
      const registry = fakeRegistry([])
      bindSettingsMigrate(ipc, {
        settings,
        dialog,
        currentDirs,
        userData: { currentUserData: userData },
        registry: registry.ops
      })

      await expect(ipc.invoke(IPC.settingsMigrate, { kind: 'userData' })).resolves.toEqual({
        canceled: false,
        needRestart: true,
        target,
        copiedFiles: 1
      })
      expect(await readFile(join(target, 'Preferences'), 'utf8')).toBe('{}')
      expect(registry.values).toEqual({
        [REG_VALUE_DATA_ROOT]: target,
        [REG_VALUE_CLEANUP_OLD]: userData
      })
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  })
})

describe('bindAppRelaunch（Rider X3：迁移成功后自动重启）', () => {
  it('app:relaunch 无入参：先 relaunch 再 exit(0)', async () => {
    const ipc = fakeIpc()
    const calls: string[] = []
    const app = {
      relaunch: vi.fn(() => {
        calls.push('relaunch')
      }),
      exit: vi.fn((code: number) => {
        calls.push(`exit:${code}`)
      })
    }
    bindAppRelaunch(ipc, app)

    await expect(ipc.invoke(IPC.appRelaunch)).resolves.toBeUndefined()
    expect(app.relaunch).toHaveBeenCalledTimes(1)
    expect(app.exit).toHaveBeenCalledWith(0)
    expect(calls).toEqual(['relaunch', 'exit:0'])
  })
})

describe('bindMedia', () => {
  function fakeService(info: MediaInfo, peaks: PeaksResult, pcm: PcmResult) {
    return {
      probe: vi.fn(async (_path: string) => info),
      peaks: vi.fn(async (_path: string, _buckets?: number) => peaks),
      decodePcm: vi.fn(async (_path: string, _rate: number) => pcm)
    }
  }

  it('路径非法时拒绝', async () => {
    const ipc = fakeIpc()
    const svc = fakeService({} as MediaInfo, { peaks: [], durationMs: 0 }, { sampleRate: 0, channels: 0, data: new ArrayBuffer(0) })
    bindMedia(ipc, svc)
    await expect(ipc.invoke(IPC.mediaProbe, 'C:/definitely/not/here.wav')).rejects.toThrow('invalid path')
    await expect(ipc.invoke(IPC.mediaPeaks, 123)).rejects.toThrow('invalid path')
    await expect(ipc.invoke(IPC.mediaDecodePcm, undefined, 48000)).rejects.toThrow('invalid path')
    expect(svc.probe).not.toHaveBeenCalled()
  })

  it('合法路径直通服务并带出结果', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-media-'))
    try {
      const file = join(dir, 'a.wav')
      await writeFile(file, '')
      const info: MediaInfo = {
        path: file,
        durationMs: 2000,
        hasAudio: true,
        hasVideo: false,
        audioCodec: 'pcm_s16le',
        container: 'wav',
        sampleRate: 44100,
        bitDepth: 16,
        engineHint: 'media'
      }
      const peaks: PeaksResult = { peaks: [0.5], durationMs: 2000 }
      const pcm: PcmResult = { sampleRate: 48000, channels: 2, data: new ArrayBuffer(16) }
      const ipc = fakeIpc()
      const svc = fakeService(info, peaks, pcm)
      bindMedia(ipc, svc)

      await expect(ipc.invoke(IPC.mediaProbe, file)).resolves.toBe(info)
      await expect(ipc.invoke(IPC.mediaPeaks, file, 64)).resolves.toBe(peaks)
      const out = (await ipc.invoke(IPC.mediaDecodePcm, file, 48000)) as PcmResult
      expect(out.data).toBeInstanceOf(ArrayBuffer)
      expect(out.data.byteLength).toBe(16)
      expect(svc.probe).toHaveBeenCalledWith(file)
      expect(svc.peaks).toHaveBeenCalledWith(file, 64)
      expect(svc.decodePcm).toHaveBeenCalledWith(file, 48000)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('decodePcm 目标采样率非数字时拒绝', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-media-'))
    try {
      const file = join(dir, 'a.wav')
      await writeFile(file, '')
      const ipc = fakeIpc()
      bindMedia(ipc, fakeService({} as MediaInfo, { peaks: [], durationMs: 0 }, { sampleRate: 0, channels: 0, data: new ArrayBuffer(0) }))
      await expect(ipc.invoke(IPC.mediaDecodePcm, file, 'fast')).rejects.toThrow('invalid sample rate')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('bindRecognition', () => {
  function options(): RecognitionOptions {
    return {
      engine: 'text',
      language: 'en',
      backend: 'auto',
      diarize: false,
      timestamps: true,
      markUncertain: true,
      punctuation: true,
      normalizeText: true,
      outputs: ['txt']
    }
  }

  function fakeService() {
    return {
      enqueue: vi.fn(async (_input: { path: string; options: RecognitionOptions }) => ({ jobId: 'job-1' })),
      cancel: vi.fn(),
      engines: vi.fn(() => ({
        engines: [{ id: 'text', label: 'Text import', available: true }],
        diarization: { available: false, reason: 'models missing' }
      })),
      subscribe: vi.fn(() => () => undefined)
    }
  }

  it('start 校验路径与选项形状后透传', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-recognition-'))
    try {
      const file = join(dir, 'a.txt')
      await writeFile(file, 'hello\n', 'utf8')
      const ipc = fakeIpc()
      const svc = fakeService()
      bindRecognition(ipc, { service: svc as unknown as RecognitionService })

      await expect(
        ipc.invoke(IPC.recognitionStart, { path: join(dir, 'missing.txt'), options: options() })
      ).rejects.toThrow('invalid path')
      await expect(ipc.invoke(IPC.recognitionStart, 42)).rejects.toThrow('invalid path')
      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: { engine: 'text' } })
      ).rejects.toThrow('invalid recognition options')
      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: { ...options(), backend: 'bogus' } })
      ).rejects.toThrow('invalid recognition options')
      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: { ...options(), outputs: ['pdf'] } })
      ).rejects.toThrow('invalid recognition options')
      // wordSplit 可选布尔：非布尔拒绝，true/false 均放行（issue #8）
      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: { ...options(), wordSplit: 'yes' } })
      ).rejects.toThrow('invalid recognition options')

      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: options() })
      ).resolves.toEqual({ jobId: 'job-1' })
      expect(svc.enqueue).toHaveBeenCalledWith({ path: file, options: options() })
      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: { ...options(), wordSplit: true } })
      ).resolves.toEqual({ jobId: 'job-1' })
      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: { ...options(), wordSplit: false } })
      ).resolves.toEqual({ jobId: 'job-1' })
      expect(svc.enqueue).toHaveBeenLastCalledWith({
        path: file,
        options: { ...options(), wordSplit: false }
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('cancel 校验 jobId；engines 直通', async () => {
    const ipc = fakeIpc()
    const svc = fakeService()
    bindRecognition(ipc, { service: svc as unknown as RecognitionService })

    await expect(ipc.invoke(IPC.recognitionCancel, 42)).rejects.toThrow('invalid job id')
    await ipc.invoke(IPC.recognitionCancel, 'job-9')
    expect(svc.cancel).toHaveBeenCalledWith('job-9')

    expect(await ipc.invoke(IPC.recognitionEngines)).toEqual({
      engines: [{ id: 'text', label: 'Text import', available: true }],
      diarization: { available: false, reason: 'models missing' }
    })
  })
})

describe('bindRecognitionReveal', () => {
  it('校验路径存在后调用 shell.showItemInFolder；不存在/非法路径拒绝', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-reveal-'))
    try {
      const file = join(dir, 'out.txt')
      await writeFile(file, 'x', 'utf8')
      const ipc = fakeIpc()
      const shell = { showItemInFolder: vi.fn() }
      bindRecognitionReveal(ipc, shell)

      await expect(ipc.invoke(IPC.recognitionRevealOutputs, file)).resolves.toBeUndefined()
      expect(shell.showItemInFolder).toHaveBeenCalledWith(file)

      await expect(
        ipc.invoke(IPC.recognitionRevealOutputs, join(dir, 'missing.txt'))
      ).rejects.toThrow('invalid path')
      await expect(ipc.invoke(IPC.recognitionRevealOutputs, 42)).rejects.toThrow('invalid path')
      expect(shell.showItemInFolder).toHaveBeenCalledTimes(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('bindDialog', () => {
  it("'any' 枚举音频/视频/图片/文本扩展（Ruling Q18），非法 kind 拒绝", async () => {
    const ipc = fakeIpc()
    const seen: Array<{ filters?: Array<{ extensions: string[] }> }> = []
    const dialog = {
      showOpenDialog: vi.fn(async (options: { filters?: Array<{ extensions: string[] }> }) => {
        seen.push(options)
        return { canceled: false, filePaths: ['D:/media/a.wav'] }
      })
    }
    bindDialog(ipc, dialog)

    expect(await ipc.invoke(IPC.dialogOpen, 'any')).toEqual(['D:/media/a.wav'])
    const extensions = (seen[0]?.filters ?? []).flatMap((filter) => filter.extensions)
    for (const ext of ['mp3', 'wav', 'ape', 'mp4', 'mkv', 'png', 'webp', 'txt', 'md', 'srt', 'vtt']) {
      expect(extensions).toContain(ext)
    }
    // '*' 兜底仍在（未知后缀也可手动选择）
    expect(extensions).toContain('*')

    await expect(ipc.invoke(IPC.dialogOpen, 'bogus')).rejects.toThrow('invalid dialog kind')
  })
})

describe('bindModels', () => {
  it('models:list 直通模型管理器', async () => {
    const ipc = fakeIpc()
    const statuses: ModelStatus[] = [
      {
        id: 'whisper-base',
        kind: 'whisper',
        fileName: 'ggml-base.bin',
        path: 'D:/models/ggml-base.bin',
        present: true,
        sizeBytes: 147951465,
        mtimeMs: 1
      }
    ]
    const manager = { list: vi.fn(async () => statuses) }
    bindModels(ipc, manager)
    expect(await ipc.invoke(IPC.modelsList)).toEqual(statuses)
  })
})

describe('bindModels 下载/导入/删除（Plan 4 T7）', () => {
  /** 带进度回调的下载桩：手动控制 settle，便于断言 fire-and-forget 语义 */
  function fakeModels() {
    let settle: { resolve(): void; reject(err: Error): void } | null = null
    const download = vi.fn<
      (id: ModelId, onProgress?: (p: DownloadProgress) => void) => Promise<void>
    >((_id, onProgress) => {
      onProgress?.({ received: 5, total: 10 })
      return new Promise<void>((resolve, reject) => {
        settle = { resolve, reject }
      })
    })
    return {
      list: vi.fn(async () => [] as ModelStatus[]),
      download,
      importLocal: vi.fn(async (_id: ModelId, _filePath: string) => undefined),
      remove: vi.fn(async (_id: ModelId) => undefined),
      resolveDownload(): void {
        settle?.resolve()
      },
      rejectDownload(err: Error): void {
        settle?.reject(err)
      }
    }
  }

  /** 让 fire-and-forget 的微任务链落定 */
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  it('models:download 校验 id 后异步启动，进度/完成经 models:progress 广播', async () => {
    const ipc = fakeIpc()
    const models = fakeModels()
    const events: Array<{ channel: string; payload: unknown }> = []
    bindModels(ipc, models, {
      broadcast: (channel, payload) => events.push({ channel, payload })
    })

    await expect(ipc.invoke(IPC.modelsDownload, { id: 'bogus' })).rejects.toThrow(
      'invalid model id'
    )
    await expect(ipc.invoke(IPC.modelsDownload, null)).rejects.toThrow('invalid model id')
    expect(models.download).not.toHaveBeenCalled()

    // fire-and-forget：下载尚未结束，invoke 立即 resolve
    await expect(ipc.invoke(IPC.modelsDownload, { id: 'whisper-base' })).resolves.toBeUndefined()
    expect(models.download).toHaveBeenCalledWith('whisper-base', expect.any(Function))
    expect(events[0]).toEqual({
      channel: IPC.modelsProgress,
      payload: { id: 'whisper-base', received: 5, total: 10 }
    })

    models.resolveDownload()
    await flush()
    expect(events.at(-1)).toEqual({
      channel: IPC.modelsProgress,
      payload: { id: 'whisper-base', received: 5, total: 10, done: true }
    })
  })

  it('下载失败广播 done+error（不抛回 invoke）', async () => {
    const ipc = fakeIpc()
    const models = fakeModels()
    const events: Array<{ channel: string; payload: unknown }> = []
    bindModels(ipc, models, {
      broadcast: (channel, payload) => events.push({ channel, payload })
    })

    await ipc.invoke(IPC.modelsDownload, { id: 'tts-melo' })
    models.rejectDownload(new Error('network down'))
    await flush()
    expect(events.at(-1)).toEqual({
      channel: IPC.modelsProgress,
      payload: { id: 'tts-melo', received: 5, total: 10, done: true, error: 'network down' }
    })
  })

  it('models:import 走打开对话框：取消返回 null，选中文件后 importLocal', async () => {
    const ipc = fakeIpc()
    const models = fakeModels()
    const dialog = {
      showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ['D:/dl/model.onnx'] }))
    }
    bindModels(ipc, models, { dialog })

    await expect(ipc.invoke(IPC.modelsImport, { id: 'bogus' })).rejects.toThrow(
      'invalid model id'
    )
    expect(dialog.showOpenDialog).not.toHaveBeenCalled()

    await expect(ipc.invoke(IPC.modelsImport, { id: 'tts-melo' })).resolves.toBe(
      'D:/dl/model.onnx'
    )
    expect(models.importLocal).toHaveBeenCalledWith('tts-melo', 'D:/dl/model.onnx')

    dialog.showOpenDialog.mockImplementationOnce(async () => ({ canceled: true, filePaths: [] }))
    await expect(ipc.invoke(IPC.modelsImport, { id: 'tts-melo' })).resolves.toBeNull()
    expect(models.importLocal).toHaveBeenCalledTimes(1)
  })

  it('进度按整数百分比节流：同百分比重复回调不广播，done 始终广播最新值', async () => {
    const ipc = fakeIpc()
    const events: Array<{ channel: string; payload: unknown }> = []
    let resolveDownload!: () => void
    const download = vi.fn<
      (id: ModelId, onProgress?: (p: DownloadProgress) => void) => Promise<void>
    >((_id, onProgress) => {
      for (const p of [
        { received: 1, total: 10 }, // 10%
        { received: 2, total: 10 }, // 20%
        { received: 2, total: 10 }, // 20% 重复 → 节流
        { received: 3, total: 10 }, // 30%
        { received: 3, total: 10 } // 30% 重复 → 节流
      ]) {
        onProgress?.(p)
      }
      return new Promise<void>((resolve) => {
        resolveDownload = resolve
      })
    })
    bindModels(
      ipc,
      { list: vi.fn(async () => [] as ModelStatus[]), download },
      { broadcast: (channel, payload) => events.push({ channel, payload }) }
    )

    await ipc.invoke(IPC.modelsDownload, { id: 'whisper-base' })
    expect(events.map((event) => (event.payload as { received: number }).received)).toEqual([
      1, 2, 3
    ])

    resolveDownload()
    await flush()
    // 最终事件不受节流影响，携带最后一次进度
    expect(events.at(-1)).toEqual({
      channel: IPC.modelsProgress,
      payload: { id: 'whisper-base', received: 3, total: 10, done: true }
    })
  })

  it('同一 id 下载在途时再次发起被拒绝；settle 后可重新下载', async () => {
    const ipc = fakeIpc()
    const models = fakeModels()
    bindModels(ipc, models, { broadcast: () => undefined })

    await ipc.invoke(IPC.modelsDownload, { id: 'whisper-base' })
    expect(models.download).toHaveBeenCalledTimes(1)

    await expect(ipc.invoke(IPC.modelsDownload, { id: 'whisper-base' })).rejects.toThrow(
      'download already in progress'
    )
    expect(models.download).toHaveBeenCalledTimes(1)

    models.resolveDownload()
    await flush()
    // settle 后守卫释放 → 可再次下载
    await expect(ipc.invoke(IPC.modelsDownload, { id: 'whisper-base' })).resolves.toBeUndefined()
    expect(models.download).toHaveBeenCalledTimes(2)
    models.resolveDownload()
    await flush()
  })

  it('models:remove 校验 id 后删除', async () => {
    const ipc = fakeIpc()
    const models = fakeModels()
    bindModels(ipc, models)

    await expect(ipc.invoke(IPC.modelsRemove, { id: 'nope' })).rejects.toThrow('invalid model id')
    await expect(ipc.invoke(IPC.modelsRemove, { id: 'tts-melo' })).resolves.toBeUndefined()
    expect(models.remove).toHaveBeenCalledWith('tts-melo')
  })
})

describe('bindAppPaths（Plan 4 T7 存储设置）', () => {
  const paths: AppPaths = {
    modelsDir: 'D:/aurora/models',
    exportsDir: 'D:/aurora/exports',
    userDataDir: 'D:/aurora/userData'
  }

  it('app:paths 返回三目录；app:openDir 仅放行已知目录并先建目录', async () => {
    const ipc = fakeIpc()
    const shell = { openPath: vi.fn(async () => '') }
    const mkdir = vi.fn(async (_path: string) => undefined)
    bindAppPaths(ipc, { paths, shell, mkdir })

    expect(await ipc.invoke(IPC.appPaths)).toEqual(paths)

    await expect(ipc.invoke(IPC.appOpenDir, paths.modelsDir)).resolves.toBeUndefined()
    expect(mkdir).toHaveBeenCalledWith(paths.modelsDir)
    expect(shell.openPath).toHaveBeenCalledWith(paths.modelsDir)

    await expect(ipc.invoke(IPC.appOpenDir, 'C:/Windows')).rejects.toThrow('invalid dir')
    await expect(ipc.invoke(IPC.appOpenDir, 42)).rejects.toThrow('invalid dir')
    expect(shell.openPath).toHaveBeenCalledTimes(1)
  })

  it('shell.openPath 返回非空错误串时抛出（UI toast 提示）', async () => {
    const ipc = fakeIpc()
    const shell = { openPath: vi.fn(async () => 'Failed to open path') }
    bindAppPaths(ipc, { paths, shell })

    await expect(ipc.invoke(IPC.appOpenDir, paths.exportsDir)).rejects.toThrow(
      'Failed to open path'
    )
  })
})

describe('bindLibraryUpdate', () => {
  it('updateTranscript 严格校验 recordId 与 doc 后透传', async () => {
    const ipc = fakeIpc()
    const library = {
      updateTranscript: vi.fn(async (recordId: string, _doc: unknown) => ({ id: recordId }))
    }
    bindLibraryUpdate(ipc, library as unknown as LibraryService)
    const doc = { version: 1, segments: [{ text: 'a', start: 0, end: 1, words: [] }] }

    expect(await ipc.invoke(IPC.libraryUpdateTranscript, 'rec-1', doc)).toEqual({ id: 'rec-1' })
    expect(library.updateTranscript).toHaveBeenCalledWith('rec-1', doc)

    await expect(ipc.invoke(IPC.libraryUpdateTranscript, 1, doc)).rejects.toThrow('invalid record id')
    await expect(
      ipc.invoke(IPC.libraryUpdateTranscript, 'rec-1', { version: 2, segments: [] })
    ).rejects.toThrow('invalid transcript json')
    expect(library.updateTranscript).toHaveBeenCalledTimes(1)
  })
})

describe('bindLibraryQueries（Plan 3 T9 记录页）', () => {
  function fakeLibrary() {
    return {
      listRecords: vi.fn(async () => [{ id: 'rec-1' }]),
      listMaterials: vi.fn(async () => [{ id: 'mat-1' }]),
      getTranscript: vi.fn(async (recordId: string) => ({ version: 1, segments: [{ text: recordId }] })),
      setCategory: vi.fn(async (materialId: string, category: string) => ({ id: materialId, category })),
      removeRecord: vi.fn(async (_id: string, _opts?: { deleteFiles?: boolean }) => ({
        removedFiles: 0
      }))
    }
  }

  it('list 单次返回 records+materials；getTranscript 校验 recordId 后透传（缺失返回 null）', async () => {
    const ipc = fakeIpc()
    const library = fakeLibrary()
    bindLibraryQueries(ipc, { library: library as unknown as LibraryService, shell: { showItemInFolder: vi.fn() } })

    expect(await ipc.invoke(IPC.libraryList)).toEqual({
      records: [{ id: 'rec-1' }],
      materials: [{ id: 'mat-1' }]
    })

    await expect(ipc.invoke(IPC.libraryGetTranscript, { recordId: 'rec-1' })).resolves.toEqual({
      version: 1,
      segments: [{ text: 'rec-1' }]
    })
    expect(library.getTranscript).toHaveBeenCalledWith('rec-1')
    await expect(ipc.invoke(IPC.libraryGetTranscript, { recordId: '' })).rejects.toThrow(
      'invalid record id'
    )
    await expect(ipc.invoke(IPC.libraryGetTranscript, null)).rejects.toThrow('invalid record id')
  })

  it('setCategory 严格校验枚举（新枚举与旧值均放行，未知拒绝）；removeRecord 校验 id', async () => {
    const ipc = fakeIpc()
    const library = fakeLibrary()
    bindLibraryQueries(ipc, { library: library as unknown as LibraryService, shell: { showItemInFolder: vi.fn() } })

    await expect(
      ipc.invoke(IPC.librarySetCategory, { materialId: 'mat-1', category: 'lesson-5' })
    ).resolves.toEqual({ id: 'mat-1', category: 'lesson-5' })
    expect(library.setCategory).toHaveBeenCalledWith('mat-1', 'lesson-5')
    // 旧值在 IPC 边界放行，由服务归一化（lesson → other、pre → pre-intro）
    await expect(
      ipc.invoke(IPC.librarySetCategory, { materialId: 'mat-1', category: 'lesson' })
    ).resolves.toEqual({ id: 'mat-1', category: 'lesson' })
    expect(library.setCategory).toHaveBeenCalledWith('mat-1', 'lesson')

    await expect(
      ipc.invoke(IPC.librarySetCategory, { materialId: 'mat-1', category: 'bogus' })
    ).rejects.toThrow('invalid category')
    await expect(
      ipc.invoke(IPC.librarySetCategory, { materialId: 42, category: 'pre' })
    ).rejects.toThrow('invalid material id')

    // 删除记录：deleteFiles 缺省按 false 透传，返回 {removedFiles}
    await expect(ipc.invoke(IPC.libraryRemoveRecord, { recordId: 'rec-1' })).resolves.toEqual({
      removedFiles: 0
    })
    expect(library.removeRecord).toHaveBeenCalledWith('rec-1', { deleteFiles: false })
    await expect(
      ipc.invoke(IPC.libraryRemoveRecord, { recordId: 'rec-1', deleteFiles: true })
    ).resolves.toEqual({ removedFiles: 0 })
    expect(library.removeRecord).toHaveBeenCalledWith('rec-1', { deleteFiles: true })
    await expect(
      ipc.invoke(IPC.libraryRemoveRecord, { recordId: 'rec-1', deleteFiles: 'yes' })
    ).rejects.toThrow('invalid deleteFiles')
    await expect(
      ipc.invoke(IPC.libraryRemoveRecord, { recordId: 'rec-1', deleteFiles: 1 })
    ).rejects.toThrow('invalid deleteFiles')
    // 非法 deleteFiles 不触达服务层
    expect(library.removeRecord).toHaveBeenCalledTimes(2)
    await expect(ipc.invoke(IPC.libraryRemoveRecord, { recordId: 7 })).rejects.toThrow(
      'invalid record id'
    )
  })

  it('sourceStatus 批量探测存在性；revealSource 校验路径后 shell.showItemInFolder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-library-'))
    try {
      const present = join(dir, 'present.wav')
      await writeFile(present, '')
      const ipc = fakeIpc()
      const shell = { showItemInFolder: vi.fn() }
      bindLibraryQueries(ipc, {
        library: fakeLibrary() as unknown as LibraryService,
        shell
      })

      expect(
        await ipc.invoke(IPC.librarySourceStatus, { paths: [present, join(dir, 'missing.wav')] })
      ).toEqual([true, false])
      await expect(ipc.invoke(IPC.librarySourceStatus, { paths: 'nope' })).rejects.toThrow(
        'invalid paths'
      )
      await expect(ipc.invoke(IPC.librarySourceStatus, { paths: [1] })).rejects.toThrow(
        'invalid paths'
      )

      await expect(ipc.invoke(IPC.libraryRevealSource, { path: present })).resolves.toBeUndefined()
      expect(shell.showItemInFolder).toHaveBeenCalledWith(present)
      await expect(
        ipc.invoke(IPC.libraryRevealSource, { path: join(dir, 'missing.wav') })
      ).rejects.toThrow('invalid path')
      await expect(ipc.invoke(IPC.libraryRevealSource, { path: 42 })).rejects.toThrow(
        'invalid path'
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('bindTts', () => {
  function fakeTtsService(durationMs = 1200) {
    return {
      pickProvider: vi.fn(() => ({ id: 'sapi' })),
      synthesize: vi.fn(async (text: string, opts: { language: string }) => ({
        wavPath: 'D:/cache/tts/deadbeef.wav',
        durationMs,
        doc: {
          version: 1 as const,
          language: opts.language,
          segments: [{ text, start: 0, end: durationMs / 1000, words: [] }]
        }
      }))
    }
  }

  function fakeLibrary() {
    return {
      registerResult: vi.fn(async (input: { doc: { segments: Array<{ text: string }> } }) => ({
        record: { id: 'rec-1', title: input.doc.segments[0]?.text ?? '' },
        material: { id: 'mat-1' },
        isNewMaterial: true
      }))
    }
  }

  it('校验 text/language/titleHint 后合成、哈希并注册材料', async () => {
    const ipc = fakeIpc()
    const service = fakeTtsService()
    const library = fakeLibrary()
    const hashFile = vi.fn(async () => 'wav-sha256')
    bindTts(ipc, {
      service: service as unknown as TtsService,
      library: library as unknown as LibraryService,
      hashFile
    })

    const result = (await ipc.invoke(IPC.ttsSynthesize, {
      text: 'Hello Aurora',
      language: 'en',
      titleHint: 'My title'
    })) as { outputWavPath: string; isNewMaterial: boolean }

    expect(service.synthesize).toHaveBeenCalledWith('Hello Aurora', { language: 'en' })
    expect(hashFile).toHaveBeenCalledWith('D:/cache/tts/deadbeef.wav')
    expect(library.registerResult).toHaveBeenCalledWith(
      expect.objectContaining({
        sourcePath: 'D:/cache/tts/deadbeef.wav',
        sourceType: 'tts',
        mediaHash: 'wav-sha256',
        engine: 'text',
        language: 'en',
        durationMs: 1200,
        titleHint: 'My title'
      })
    )
    expect(result.outputWavPath).toBe('D:/cache/tts/deadbeef.wav')
    expect(result.isNewMaterial).toBe(true)
    // T8：合成结果携带 doc（text/ocr 源「TTS 合成后练习」直接 openTranscript 使用）
    expect((result as unknown as { doc: { segments: Array<{ text: string }> } }).doc.segments[0]?.text).toBe(
      'Hello Aurora'
    )
  })

  it('titleHint 缺省时用文本首行作标题', async () => {
    const ipc = fakeIpc()
    const service = fakeTtsService()
    const library = fakeLibrary()
    bindTts(ipc, {
      service: service as unknown as TtsService,
      library: library as unknown as LibraryService,
      hashFile: async () => 'h'
    })
    await ipc.invoke(IPC.ttsSynthesize, { text: '第一行标题\n正文内容', language: 'zh' })
    expect(library.registerResult).toHaveBeenCalledWith(
      expect.objectContaining({ titleHint: '第一行标题' })
    )
  })

  it('非法 payload 拒绝且不触达服务', async () => {
    const ipc = fakeIpc()
    const service = fakeTtsService()
    const library = fakeLibrary()
    bindTts(ipc, {
      service: service as unknown as TtsService,
      library: library as unknown as LibraryService,
      hashFile: async () => 'h'
    })

    await expect(ipc.invoke(IPC.ttsSynthesize, { text: '', language: 'en' })).rejects.toThrow(
      'invalid tts text'
    )
    await expect(ipc.invoke(IPC.ttsSynthesize, { text: '   ', language: 'en' })).rejects.toThrow(
      'invalid tts text'
    )
    await expect(
      ipc.invoke(IPC.ttsSynthesize, { text: 'a'.repeat(20001), language: 'en' })
    ).rejects.toThrow('invalid tts text')
    await expect(ipc.invoke(IPC.ttsSynthesize, { text: 'hi', language: 'fr' })).rejects.toThrow(
      'invalid tts language'
    )
    await expect(
      ipc.invoke(IPC.ttsSynthesize, { text: 'hi', language: 'en', titleHint: 42 })
    ).rejects.toThrow('invalid tts title')
    await expect(ipc.invoke(IPC.ttsSynthesize, null)).rejects.toThrow('invalid tts text')
    expect(service.synthesize).not.toHaveBeenCalled()
  })
})

describe('bindWeek（Plan 4 T2 每周抽题）', () => {
  it('week:get / week:redraw 直通服务并带出结果', async () => {
    const ipc = fakeIpc()
    const set = { week: '2026-W51', lessons: ['l1', 'l2'], pre: 'p-intro', createdAt: 1 }
    const svc = {
      get: vi.fn(async () => set),
      redraw: vi.fn(async () => ({ ...set, createdAt: 2 }))
    }
    bindWeek(ipc, svc)

    expect(await ipc.invoke(IPC.weekGet)).toEqual(set)
    expect(svc.get).toHaveBeenCalledTimes(1)
    expect(await ipc.invoke(IPC.weekRedraw)).toEqual({ ...set, createdAt: 2 })
    expect(svc.redraw).toHaveBeenCalledTimes(1)
  })
})

describe('bindToolbox（Plan 5 T1 媒体工具箱）', () => {
  /** 手动 settle 的服务桩：启动后立即上报一次 0.5 进度 */
  function fakeToolbox() {
    let resolveRun: ((value: { outputPath: string }) => void) | null = null
    let rejectRun: ((err: Error) => void) | null = null
    const run = vi.fn(
      (
        _input: { task: string; path: string; options: unknown },
        ctx: { onProgress(progress: number): void }
      ) => {
        ctx.onProgress(0.5)
        return new Promise<{ outputPath: string }>((resolve, reject) => {
          resolveRun = resolve
          rejectRun = reject
        })
      }
    )
    return {
      run,
      resolveRun(outputPath: string): void {
        resolveRun?.({ outputPath })
      },
      rejectRun(err: Error): void {
        rejectRun?.(err)
      }
    }
  }

  /** 让 fire-and-forget 的微任务链落定 */
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  /** 计数 taskId 生成器 */
  function counter(): () => string {
    let n = 0
    return () => `task-${++n}`
  }

  it('校验矩阵：任务枚举 / 路径存在性 / 后缀白名单 / 目标格式 / 裁剪区间', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-toolbox-'))
    try {
      const wav = join(dir, 'a.wav')
      const txt = join(dir, 'notes.txt')
      await writeFile(wav, '')
      await writeFile(txt, 'x', 'utf8')
      const ipc = fakeIpc()
      const svc = fakeToolbox()
      bindToolbox(ipc, {
        service: svc as unknown as ToolboxService,
        broadcast: () => undefined,
        shell: { showItemInFolder: vi.fn() },
        taskIdGen: counter()
      })

      await expect(
        ipc.invoke(IPC.toolboxRun, { task: 'bogus', path: wav, options: {} })
      ).rejects.toThrow('invalid toolbox task')
      await expect(
        ipc.invoke(IPC.toolboxRun, { task: 'convert', path: join(dir, 'missing.wav') })
      ).rejects.toThrow('invalid path')
      await expect(
        ipc.invoke(IPC.toolboxRun, { task: 'convert', path: txt, options: { targetFormat: 'mp3' } })
      ).rejects.toThrow('unsupported file type')
      await expect(
        ipc.invoke(IPC.toolboxRun, { task: 'convert', path: wav, options: {} })
      ).rejects.toThrow('invalid target format')
      await expect(
        ipc.invoke(IPC.toolboxRun, {
          task: 'extract',
          path: wav,
          options: { targetFormat: 'aiff' }
        })
      ).rejects.toThrow('invalid target format')

      const badRanges: Array<Record<string, unknown>> = [
        { startSec: -1, endSec: 2 },
        { startSec: 3, endSec: 3 },
        { startSec: 4, endSec: 2 },
        { startSec: 0, endSec: 86401 },
        { startSec: '0', endSec: 2 },
        { startSec: 0, endSec: Number.NaN },
        {}
      ]
      for (const options of badRanges) {
        await expect(
          ipc.invoke(IPC.toolboxRun, { task: 'trim', path: wav, options })
        ).rejects.toThrow('invalid trim range')
      }
      expect(svc.run).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('合法任务立即返回 taskId，进度/完成经 toolbox:progress 广播（done 携带 outputPath）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-toolbox-'))
    try {
      const wav = join(dir, 'a.wav')
      await writeFile(wav, '')
      const ipc = fakeIpc()
      const svc = fakeToolbox()
      const events: Array<{ channel: string; payload: unknown }> = []
      bindToolbox(ipc, {
        service: svc as unknown as ToolboxService,
        broadcast: (channel, payload) => events.push({ channel, payload }),
        shell: { showItemInFolder: vi.fn() },
        taskIdGen: counter()
      })

      await expect(
        ipc.invoke(IPC.toolboxRun, { task: 'convert', path: wav, options: { targetFormat: 'mp3' } })
      ).resolves.toEqual({ taskId: 'task-1' })
      expect(svc.run).toHaveBeenCalledWith(
        { task: 'convert', path: wav, options: { targetFormat: 'mp3' } },
        expect.any(Object)
      )
      expect(events[0]).toEqual({
        channel: IPC.toolboxProgress,
        payload: { taskId: 'task-1', progress: 0.5 }
      })

      // 在途守卫：同一时刻只允许一个任务
      await expect(
        ipc.invoke(IPC.toolboxRun, { task: 'loudnorm', path: wav, options: {} })
      ).rejects.toThrow('toolbox task already running')
      expect(svc.run).toHaveBeenCalledTimes(1)

      svc.resolveRun('D:/media/aurora-toolbox/a.mp3')
      await flush()
      expect(events.at(-1)).toEqual({
        channel: IPC.toolboxProgress,
        payload: {
          taskId: 'task-1',
          progress: 1,
          done: true,
          outputPath: 'D:/media/aurora-toolbox/a.mp3'
        }
      })

      // settle 后可再次发起（loudnorm 无参数）
      await expect(
        ipc.invoke(IPC.toolboxRun, { task: 'loudnorm', path: wav, options: {} })
      ).resolves.toEqual({ taskId: 'task-2' })
      expect(svc.run).toHaveBeenLastCalledWith(
        { task: 'loudnorm', path: wav, options: {} },
        expect.any(Object)
      )
      svc.resolveRun('D:/media/aurora-toolbox/a.loudnorm.wav')
      await flush()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('任务失败广播 done+error（不抛回 invoke）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-toolbox-'))
    try {
      const wav = join(dir, 'a.wav')
      await writeFile(wav, '')
      const ipc = fakeIpc()
      const svc = fakeToolbox()
      const events: Array<{ channel: string; payload: unknown }> = []
      bindToolbox(ipc, {
        service: svc as unknown as ToolboxService,
        broadcast: (channel, payload) => events.push({ channel, payload }),
        shell: { showItemInFolder: vi.fn() },
        taskIdGen: counter()
      })

      await ipc.invoke(IPC.toolboxRun, {
        task: 'trim',
        path: wav,
        options: { startSec: 0, endSec: 1 }
      })
      svc.rejectRun(new Error('ffmpeg failed (1): boom'))
      await flush()
      expect(events.at(-1)).toEqual({
        channel: IPC.toolboxProgress,
        payload: {
          taskId: 'task-1',
          progress: 0,
          done: true,
          error: 'ffmpeg failed (1): boom'
        }
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('toolbox:reveal 校验路径存在后 shell.showItemInFolder；不存在/非法拒绝', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-toolbox-'))
    try {
      const out = join(dir, 'a.mp3')
      await writeFile(out, '')
      const ipc = fakeIpc()
      const shell = { showItemInFolder: vi.fn() }
      bindToolbox(ipc, {
        service: fakeToolbox() as unknown as ToolboxService,
        broadcast: () => undefined,
        shell
      })

      await expect(ipc.invoke(IPC.toolboxReveal, out)).resolves.toBeUndefined()
      expect(shell.showItemInFolder).toHaveBeenCalledWith(out)
      await expect(
        ipc.invoke(IPC.toolboxReveal, join(dir, 'missing.mp3'))
      ).rejects.toThrow('invalid path')
      await expect(ipc.invoke(IPC.toolboxReveal, 42)).rejects.toThrow('invalid path')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('bindWindow（Plan 6 T2 标题栏按钮主题适配）', () => {
  /** 标题栏窗口桩：记录 setTitleBarOverlay / setBackgroundColor 入参 */
  function fakeWindow(destroyed = false) {
    return {
      isDestroyed: () => destroyed,
      setTitleBarOverlay: vi.fn<(options: { color: string; symbolColor: string; height: number }) => void>(),
      setBackgroundColor: vi.fn<(color: string) => void>()
    }
  }

  it('channel 契约固定为 window:theme', () => {
    expect(IPC.windowTheme).toBe('window:theme')
  })

  it('mode 非 dark/light 时拒绝且不触达任何窗口', async () => {
    const ipc = fakeIpc()
    const win = fakeWindow()
    bindWindow(ipc, { windows: () => [win] })

    for (const payload of [{ mode: 'bogus' }, { mode: 'system' }, {}, null, 'light', 42]) {
      await expect(ipc.invoke(IPC.windowTheme, payload)).rejects.toThrow('invalid theme mode')
    }
    expect(win.setTitleBarOverlay).not.toHaveBeenCalled()
    expect(win.setBackgroundColor).not.toHaveBeenCalled()
  })

  it('dark/light 对每个存活窗口应用精确配色（跳过已销毁窗口）', async () => {
    const ipc = fakeIpc()
    const alive = fakeWindow()
    const dead = fakeWindow(true)
    bindWindow(ipc, { windows: () => [alive, dead] })

    await expect(ipc.invoke(IPC.windowTheme, { mode: 'dark' })).resolves.toBeUndefined()
    expect(alive.setTitleBarOverlay).toHaveBeenCalledWith({
      color: '#0B0C12',
      symbolColor: '#E7E9EE',
      height: 40
    })
    expect(alive.setBackgroundColor).toHaveBeenCalledWith('#0B0C12')
    expect(dead.setTitleBarOverlay).not.toHaveBeenCalled()
    expect(dead.setBackgroundColor).not.toHaveBeenCalled()

    await ipc.invoke(IPC.windowTheme, { mode: 'light' })
    expect(alive.setTitleBarOverlay).toHaveBeenLastCalledWith({
      color: '#F4F5FA',
      symbolColor: '#14161F',
      height: 40
    })
    expect(alive.setBackgroundColor).toHaveBeenLastCalledWith('#F4F5FA')
    expect(dead.setTitleBarOverlay).not.toHaveBeenCalled()
  })

  it('setBackgroundColor 失败不影响标题栏配色下发', async () => {
    const ipc = fakeIpc()
    const win = fakeWindow()
    win.setBackgroundColor.mockImplementation(() => {
      throw new Error('window closing')
    })
    bindWindow(ipc, { windows: () => [win] })

    await expect(ipc.invoke(IPC.windowTheme, { mode: 'light' })).resolves.toBeUndefined()
    expect(win.setTitleBarOverlay).toHaveBeenCalledWith({
      color: '#F4F5FA',
      symbolColor: '#14161F',
      height: 40
    })
  })
})

describe('bindCache（Plan 6 T7 / Ruling U3 缓存统计与清理）', () => {
  it('cache:stat / cache:clear 走真实服务：统计两子目录、清空重建并返回释放量', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'aurora-ipc-cache-'))
    try {
      await mkdir(join(cacheDir, 'tts'), { recursive: true })
      await mkdir(join(cacheDir, 'recognition'), { recursive: true })
      await writeFile(join(cacheDir, 'tts', 'a.wav'), 'a'.repeat(64))
      await writeFile(join(cacheDir, 'recognition', 'b.wav'), 'b'.repeat(36))

      const ipc = fakeIpc()
      bindCache(ipc, createCacheService({ cacheDir }))

      await expect(ipc.invoke(IPC.cacheStat)).resolves.toEqual({
        ttsBytes: 64,
        recognitionBytes: 36,
        totalBytes: 100
      })
      await expect(ipc.invoke(IPC.cacheClear)).resolves.toEqual({ freedBytes: 100 })
      await expect(ipc.invoke(IPC.cacheStat)).resolves.toEqual({
        ttsBytes: 0,
        recognitionBytes: 0,
        totalBytes: 0
      })
    } finally {
      await rm(cacheDir, { recursive: true, force: true })
    }
  })

  it('通道契约固定为 cache:stat / cache:clear（无入参）', () => {
    expect(IPC.cacheStat).toBe('cache:stat')
    expect(IPC.cacheClear).toBe('cache:clear')
  })
})
