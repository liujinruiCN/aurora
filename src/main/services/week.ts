import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { drawWeekSet, isoWeekKey, type WeekSet } from '@shared/weekset'

/**
 * 每周抽题服务（Plan 4 T2）：
 * - 每 ISO 周一条 WeekSet，持久化在 `<libraryDir>/weekly.json`（原子写 tmp + rename）；
 * - `get()`：同周已存 → 直接复用；无/损坏/跨周 → 现抽并覆盖持久化（R3：不足不抛错）；
 * - `redraw()`：无视已存结果，覆盖重抽（同周内 createdAt 刷新）。
 *
 * 索引读改写串行化：并发 get 只抽一次，避免互相覆盖。
 */

/** 材料源（LibraryService 子集；结构化注入便于测试） */
export interface WeekLibrarySource {
  listMaterials(): Promise<{ id: string; category: string }[]>
}

export interface WeekServiceDeps {
  library: WeekLibrarySource
  /** weekly.json 的完整路径（通常 `<libraryDir>/weekly.json`） */
  file: string
  /** 测试注入随机源；默认 Math.random */
  rng?: () => number
  /** 测试注入时钟；默认系统时间 */
  now?: () => Date
}

export interface WeekService {
  /** 本周题集：首次读取即抽并持久化；同周幂等 */
  get(): Promise<WeekSet>
  /** 重抽并覆盖当周结果 */
  redraw(): Promise<WeekSet>
}

export type { WeekSet }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWeekSet(value: unknown): value is WeekSet {
  if (!isRecord(value)) return false
  return (
    typeof value['week'] === 'string' &&
    value['week'].length > 0 &&
    Array.isArray(value['lessons']) &&
    value['lessons'].every((item) => typeof item === 'string') &&
    (value['pre'] === null || typeof value['pre'] === 'string') &&
    typeof value['createdAt'] === 'number' &&
    Number.isFinite(value['createdAt'])
  )
}

export function createWeekService(deps: WeekServiceDeps): WeekService {
  const rng = deps.rng ?? (() => Math.random())
  const now = deps.now ?? (() => new Date())

  /**
   * 读取已存题集：文件缺失（ENOENT）/ JSON 损坏 / 形状不符一律视为「无」，
   * 交由下一次抽取重写；其余 fs 错误（EACCES/EISDIR…）上抛暴露真实 I/O 故障。
   */
  async function readStored(): Promise<WeekSet | null> {
    let raw: string
    try {
      raw = await readFile(deps.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return null
    }
    return isWeekSet(parsed) ? parsed : null
  }

  /** 原子写题集：tmp + rename（目录不存在则创建） */
  async function persist(next: WeekSet): Promise<void> {
    await mkdir(dirname(deps.file), { recursive: true })
    const tmp = `${deps.file}.tmp`
    await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
    await rename(tmp, deps.file)
  }

  async function drawAndPersist(current: Date): Promise<WeekSet> {
    const materials = await deps.library.listMaterials()
    const draw = drawWeekSet(materials, rng)
    const next: WeekSet = {
      week: isoWeekKey(current),
      lessons: draw.lessons,
      pre: draw.pre,
      createdAt: current.getTime()
    }
    await persist(next)
    return next
  }

  // 串行化所有读改写：并发 get 时后到者在前者持久化后读到同周结果，不会二次抽取
  let tail: Promise<unknown> = Promise.resolve()
  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  function get(): Promise<WeekSet> {
    return exclusive(async () => {
      const current = now()
      const stored = await readStored()
      if (stored && stored.week === isoWeekKey(current)) return stored
      return drawAndPersist(current)
    })
  }

  function redraw(): Promise<WeekSet> {
    return exclusive(() => drawAndPersist(now()))
  }

  return { get, redraw }
}
