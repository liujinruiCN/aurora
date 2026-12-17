import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPracticeService } from '../src/main/services/practice'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aurora-practice-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const recordsFile = (): string => join(dir, 'records', 'practice.json')

describe('practice service', () => {
  it('≥80% 记为完成并持久化', async () => {
    const svc = createPracticeService(dir)
    const rec = await svc.report({ mediaPath: 'C:/a.mp3', listenedMs: 8500, durationMs: 10000 })
    expect(rec.completed).toBe(true)
    expect(rec.mediaPath).toBe('C:/a.mp3')
    expect(rec.listenedMs).toBe(8500)
    expect(rec.durationMs).toBe(10000)
    expect(rec.id).toBeTruthy()
    expect(Number.isFinite(Date.parse(rec.startedAt))).toBe(true)
    const all = JSON.parse(await readFile(recordsFile(), 'utf8')) as unknown[]
    expect(all).toHaveLength(1)
    expect(await svc.list()).toHaveLength(1)
  })

  it('<80% 不完成；损坏文件回退空数组', async () => {
    const svc = createPracticeService(dir)
    const rec = await svc.report({ mediaPath: 'C:/a.mp3', listenedMs: 5000, durationMs: 10000 })
    expect(rec.completed).toBe(false)
    await writeFile(recordsFile(), '{bad', 'utf8')
    // 新进程视角（无缓存）读取：损坏 → 空数组
    const fresh = createPracticeService(dir)
    expect(await fresh.list()).toHaveLength(0)
  })

  it('追加记录整体重写且 list 返回全部', async () => {
    const svc = createPracticeService(dir)
    await svc.report({ mediaPath: 'C:/a.mp3', listenedMs: 9000, durationMs: 10000 })
    await svc.report({ mediaPath: 'C:/b.mp3', listenedMs: 1000, durationMs: 10000 })
    const all = JSON.parse(await readFile(recordsFile(), 'utf8')) as Array<{ mediaPath: string }>
    expect(all.map((r) => r.mediaPath)).toEqual(['C:/a.mp3', 'C:/b.mp3'])
    expect(await createPracticeService(dir).list()).toHaveLength(2)
  })
})
