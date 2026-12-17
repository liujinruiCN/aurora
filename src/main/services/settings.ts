import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DEFAULT_SETTINGS,
  deepMerge,
  type AppSettings,
  type DeepPartial
} from '@shared/settings'

export interface SettingsService {
  get(): Promise<AppSettings>
  patch(partial: DeepPartial<AppSettings>): Promise<AppSettings>
}

export function createSettingsService(baseDir: string): SettingsService {
  const file = join(baseDir, 'settings.json')
  let cache: AppSettings | null = null

  async function get(): Promise<AppSettings> {
    if (cache) return cache
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as DeepPartial<AppSettings>
      cache = deepMerge(DEFAULT_SETTINGS, parsed)
    } catch {
      cache = structuredClone(DEFAULT_SETTINGS)
    }
    return cache
  }

  async function patch(partial: DeepPartial<AppSettings>): Promise<AppSettings> {
    const next = deepMerge(await get(), partial)
    await mkdir(baseDir, { recursive: true })
    const tmp = `${file}.tmp`
    await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
    await rename(tmp, file)
    cache = next
    return next
  }

  return { get, patch }
}
