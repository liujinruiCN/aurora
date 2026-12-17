import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  PRACTICE_COMPLETE_RATIO,
  type PracticeRecord,
  type PracticeReportInput
} from '@shared/practice'

export interface PracticeService {
  report(input: PracticeReportInput): Promise<PracticeRecord>
  list(): Promise<PracticeRecord[]>
}

const isRecord = (value: unknown): value is PracticeRecord => {
  if (typeof value !== 'object' || value === null) return false
  const r = value as Record<string, unknown>
  return (
    typeof r['id'] === 'string' &&
    typeof r['mediaPath'] === 'string' &&
    typeof r['startedAt'] === 'string' &&
    typeof r['listenedMs'] === 'number' &&
    typeof r['durationMs'] === 'number' &&
    typeof r['completed'] === 'boolean'
  )
}

/**
 * 练习记录服务（Plan 2 §5.7）：存储 `<baseDir>/records/practice.json`（数组，原子写 tmp+rename）。
 * list 读进程内缓存；文件缺失或损坏一律回退空数组，report 追加后整体重写。
 */
export function createPracticeService(baseDir: string): PracticeService {
  const dir = join(baseDir, 'records')
  const file = join(dir, 'practice.json')
  let cache: PracticeRecord[] | null = null

  async function load(): Promise<PracticeRecord[]> {
    if (cache) return cache
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      cache = Array.isArray(parsed) ? parsed.filter(isRecord) : []
    } catch {
      cache = []
    }
    return cache
  }

  async function list(): Promise<PracticeRecord[]> {
    return [...(await load())]
  }

  async function report(input: PracticeReportInput): Promise<PracticeRecord> {
    const record: PracticeRecord = {
      id: randomUUID(),
      mediaPath: input.mediaPath,
      startedAt: new Date().toISOString(),
      listenedMs: input.listenedMs,
      durationMs: input.durationMs,
      completed:
        input.durationMs > 0 && input.listenedMs / input.durationMs >= PRACTICE_COMPLETE_RATIO
    }
    const all = [...(await load()), record]
    await mkdir(dir, { recursive: true })
    const tmp = `${file}.tmp`
    await writeFile(tmp, JSON.stringify(all, null, 2), 'utf8')
    await rename(tmp, file)
    cache = all
    return record
  }

  return { report, list }
}
