import { mkdir, readdir, rm, stat as statPath } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import type { CacheClearResult, CacheStat } from '@shared/ipc'

/**
 * 缓存服务（Plan 6 T7 / Ruling U3）：设置页「清除缓存」。
 * 统计与清理范围严格限定在 cacheDir 下的 tts / recognition 两个临时子目录——
 * 绝不触碰模型、导出、材料库或 cache 内其他内容（whisper 临时文件、根散件不计入也不清理）。
 */

/** 递归累计目录内普通文件体积（字节；符号链接/目录本身不计）；目录不存在返回 0 */
export async function dirSize(dir: string): Promise<number> {
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw err
  }
  let total = 0
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      total += await dirSize(path)
    } else if (entry.isFile()) {
      total += (await statPath(path)).size
    }
  }
  return total
}

/** 缓存子目录白名单（统计与清理的唯一范围，Ruling U3） */
export const CACHE_SUBDIRS = ['tts', 'recognition'] as const

export interface CacheServiceDeps {
  /** 缓存根目录（main/index.ts 传给 TTS/识别服务的同一 userData/cache） */
  cacheDir: string
}

export interface CacheService {
  stat(): Promise<CacheStat>
  clear(): Promise<CacheClearResult>
}

export function createCacheService(deps: CacheServiceDeps): CacheService {
  const subdir = (name: string): string => join(deps.cacheDir, name)

  async function stat(): Promise<CacheStat> {
    const [ttsBytes, recognitionBytes] = await Promise.all([
      dirSize(subdir('tts')),
      dirSize(subdir('recognition'))
    ])
    return { ttsBytes, recognitionBytes, totalBytes: ttsBytes + recognitionBytes }
  }

  async function clear(): Promise<CacheClearResult> {
    // freed 以清除前统计为准（清理后目录立即重建为空，无法再量）
    const before = await stat()
    for (const name of CACHE_SUBDIRS) {
      await rm(subdir(name), { recursive: true, force: true })
      await mkdir(subdir(name), { recursive: true })
    }
    return { freedBytes: before.totalBytes }
  }

  return { stat, clear }
}
