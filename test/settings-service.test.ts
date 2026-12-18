import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSettingsService } from '../src/main/services/settings'
import { DEFAULT_SETTINGS } from '../src/shared/settings'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'aurora-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('SettingsService', () => {
  it('无文件时返回默认值', async () => {
    const svc = createSettingsService(dir)
    expect(await svc.get()).toEqual(DEFAULT_SETTINGS)
  })
  it('patch 后落盘并可被新实例读取', async () => {
    const svc = createSettingsService(dir)
    await svc.patch({ theme: 'light' })
    const raw = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
    expect(raw.theme).toBe('light')
    expect(raw.language).toBe('zh-CN')
    const svc2 = createSettingsService(dir)
    expect((await svc2.get()).theme).toBe('light')
  })
  it('损坏 JSON 回退默认且不抛错', async () => {
    await writeFile(join(dir, 'settings.json'), '{oops', 'utf8')
    const svc = createSettingsService(dir)
    expect((await svc.get()).theme).toBe('dark')
  })
  it('嵌套 patch 只改目标字段', async () => {
    const svc = createSettingsService(dir)
    const out = await svc.patch({ storage: { exportsDir: 'D:/exports' } })
    expect(out.storage.exportsDir).toBe('D:/exports')
    expect(out.storage.modelsDir).toBeNull()
  })

  it('onboardingDone 可选（Plan 6 T9）：默认未设置，patch 后落盘且新实例可见', async () => {
    const svc = createSettingsService(dir)
    // 默认不含该键 → undefined 视为首启（DEFAULT_SETTINGS 不补默认值）
    expect((await svc.get()).onboardingDone).toBeUndefined()
    const out = await svc.patch({ onboardingDone: true })
    expect(out.onboardingDone).toBe(true)
    const raw = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
    expect(raw.onboardingDone).toBe(true)
    const svc2 = createSettingsService(dir)
    expect((await svc2.get()).onboardingDone).toBe(true)
  })
})
