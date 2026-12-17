import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWeekService } from '../src/main/services/week'
import type { WeekSet } from '../src/shared/weekset'

let dir: string
let file: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aurora-week-'))
  file = join(dir, 'library', 'weekly.json')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** 材料源桩：10 课文 + 4 pre */
function fixtureMaterials() {
  return [
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `l${i + 1}`,
      category: `lesson-${i + 1}`,
      title: `Lesson ${i + 1}`,
      activeRecordId: `rec-${i + 1}`
    })),
    { id: 'p-intro', category: 'pre-intro', title: 'Intro', activeRecordId: 'rec-p1' },
    { id: 'p-child', category: 'pre-childhood', title: 'Childhood', activeRecordId: 'rec-p2' },
    { id: 'p-traffic', category: 'pre-traffic', title: 'Traffic', activeRecordId: 'rec-p3' },
    { id: 'p-house', category: 'pre-house', title: 'House', activeRecordId: 'rec-p4' }
  ]
}

function fakeLibrary(materials: ReturnType<typeof fixtureMaterials> = fixtureMaterials()) {
  return { listMaterials: vi.fn(async () => materials.map((material) => ({ ...material }))) }
}

/** 连续序列 rng：跨多次抽题依次消费预置值 */
function sequenceRng(values: number[]): () => number {
  let index = 0
  return () => {
    const value = values[Math.min(index, values.length - 1)]
    index += 1
    return value ?? 0
  }
}

async function readStored(): Promise<WeekSet> {
  return JSON.parse(await readFile(file, 'utf8')) as WeekSet
}

const WEEK51 = new Date(2026, 11, 17, 10, 0)
const WEEK52 = new Date(2026, 11, 24, 10, 0)

describe('WeekService（每周抽题持久化）', () => {
  it('首次 get：抽题并按原子写持久化 weekly.json（目录自动创建，无 tmp 残留）', async () => {
    const library = fakeLibrary()
    const rng = vi.fn(sequenceRng([0, 0, 0, 0]))
    const svc = createWeekService({ library, file, rng, now: () => WEEK51 })

    const set = await svc.get()

    expect(set).toEqual({
      week: '2026-W51',
      lessons: ['l1', 'l2'],
      pre: 'p-intro',
      createdAt: WEEK51.getTime()
    })
    expect(await readStored()).toEqual(set)
    expect(await readdir(join(dir, 'library'))).toEqual(['weekly.json'])
    // 一次抽题消费 5 个 rng：2 次分类选取 + 2 次材料选取 + 1 次 pre 选取
    expect(rng).toHaveBeenCalledTimes(5)
    expect(library.listMaterials).toHaveBeenCalledTimes(1)
  })

  it('同周再次 get 幂等：直接复用已存结果，不重抽也不读材料库', async () => {
    const library = fakeLibrary()
    const rng = vi.fn(sequenceRng([0, 0, 0, 0, 0, 0.99]))
    const svc = createWeekService({ library, file, rng, now: () => WEEK51 })

    const first = await svc.get()
    const second = await svc.get()

    expect(second).toEqual(first)
    expect(rng).toHaveBeenCalledTimes(5)
    expect(library.listMaterials).toHaveBeenCalledTimes(1)
  })

  it('并发 get：串行化后只抽一次，两次结果一致', async () => {
    const library = fakeLibrary()
    const rng = vi.fn(sequenceRng([0, 0, 0, 0, 0]))
    const svc = createWeekService({ library, file, rng, now: () => WEEK51 })

    const [a, b] = await Promise.all([svc.get(), svc.get()])
    expect(a).toEqual(b)
    expect(rng).toHaveBeenCalledTimes(5)
    expect(library.listMaterials).toHaveBeenCalledTimes(1)
  })

  it('跨周 get 自动重抽并覆盖旧周文件', async () => {
    const library = fakeLibrary()
    let current = WEEK51
    const rng = vi.fn(sequenceRng([0, 0, 0, 0, 0, 0.99, 0.99, 0.99, 0.99, 0.99]))
    const svc = createWeekService({ library, file, rng, now: () => current })

    const first = await svc.get()
    expect(first.week).toBe('2026-W51')

    current = WEEK52
    const second = await svc.get()

    expect(second.week).toBe('2026-W52')
    expect(second.lessons).toEqual(['l10', 'l9'])
    expect(second.pre).toBe('p-house')
    expect(second.createdAt).toBe(WEEK52.getTime())
    expect(await readStored()).toEqual(second)
  })

  it('redraw 覆盖当周结果并刷新 createdAt；文件同步更新', async () => {
    const library = fakeLibrary()
    let current = WEEK51
    const rng = vi.fn(sequenceRng([0, 0, 0, 0, 0, 0.99, 0.99, 0.99, 0.99, 0.99]))
    const svc = createWeekService({ library, file, rng, now: () => current })

    const first = await svc.get()
    current = new Date(WEEK51.getTime() + 60_000)
    const redrawn = await svc.redraw()

    expect(redrawn.week).toBe('2026-W51')
    expect(redrawn.lessons).toEqual(['l10', 'l9'])
    expect(redrawn.pre).toBe('p-house')
    expect(redrawn.createdAt).toBe(current.getTime())
    expect(redrawn).not.toEqual(first)
    expect(await readStored()).toEqual(redrawn)
    expect(library.listMaterials).toHaveBeenCalledTimes(2)
  })

  it('损坏 JSON 回退重抽：get 重写为合法结果而非抛错', async () => {
    await mkdir(join(dir, 'library'), { recursive: true })
    await writeFile(file, '{not-json', 'utf8')
    const svc = createWeekService({
      library: fakeLibrary(),
      file,
      rng: sequenceRng([0, 0, 0, 0]),
      now: () => WEEK51
    })

    const set = await svc.get()

    expect(set.week).toBe('2026-W51')
    expect(set.lessons).toEqual(['l1', 'l2'])
    expect(await readStored()).toEqual(set)
  })

  it('形状不符（字段类型错）同样视为损坏并重抽', async () => {
    await mkdir(join(dir, 'library'), { recursive: true })
    await writeFile(file, JSON.stringify({ week: '2026-W51', lessons: 'oops', pre: 1 }), 'utf8')
    const svc = createWeekService({
      library: fakeLibrary(),
      file,
      rng: sequenceRng([0, 0, 0, 0]),
      now: () => WEEK51
    })

    const set = await svc.get()
    expect(set.lessons).toEqual(['l1', 'l2'])
    expect(await readStored()).toEqual(set)
  })

  it('材料不足不抛错：空集照常持久化（缺口由调用方展示）', async () => {
    const svc = createWeekService({
      library: fakeLibrary([]),
      file,
      rng: sequenceRng([0]),
      now: () => WEEK51
    })

    const set = await svc.get()

    expect(set).toEqual({
      week: '2026-W51',
      lessons: [],
      pre: null,
      createdAt: WEEK51.getTime()
    })
    expect(await readStored()).toEqual(set)
  })

  it('已存结果跨周不陈旧：旧周文件在下一次 get 时被当周覆盖', async () => {
    await mkdir(join(dir, 'library'), { recursive: true })
    const stale: WeekSet = { week: '2026-W50', lessons: ['old'], pre: null, createdAt: 1 }
    await writeFile(file, JSON.stringify(stale), 'utf8')
    const svc = createWeekService({
      library: fakeLibrary(),
      file,
      rng: sequenceRng([0, 0, 0, 0]),
      now: () => WEEK51
    })

    const set = await svc.get()
    expect(set.week).toBe('2026-W51')
    expect(set.lessons).toEqual(['l1', 'l2'])
    await expect(readStored()).resolves.toEqual(set)
    await expect(access(`${file}.tmp`)).rejects.toThrow()
  })
})
