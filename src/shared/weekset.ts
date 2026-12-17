import { LESSON_CATEGORIES, PRE_CATEGORIES, normalizeCategory } from './library'

/**
 * 每周抽题（Plan 4 T2）：纯函数 + 数据结构。
 *
 * - `isoWeekKey(date)`：ISO-8601 周键（本地日历日 → '2026-W51'；跨年周归 ISO 年，
 *   如 2027-01-01 属 '2026-W53'）。
 * - `drawWeekSet(materials, rng)`：从 lesson-1..10 池去重抽 2 篇不同课文、
 *   从 pre-* 池抽 1 篇 pre；材料不足时减少数量并以 missing 标记缺口（R3：绝不抛错）。
 *
 * rng 每次取样恰好消费一次（返回 [0,1)，越界/NaN 防御性收敛），便于测试用序列桩。
 */

/** 本周抽题结果（`library/weekly.json` 持久化形状） */
export interface WeekSet {
  /** ISO 周键，如 '2026-W51' */
  week: string
  /** 抽中的课文材料 id（至多 2 个，可能不足） */
  lessons: string[]
  /** 抽中的 pre 材料 id；池空时为 null */
  pre: string | null
  /** 抽取时间（epoch 毫秒） */
  createdAt: number
}

export interface WeekDrawInput {
  id: string
  category: string
  /** 标题（可选，抽题不使用；保留材料形状以便 UI 直接回显） */
  title?: string
}

export interface WeekDraw {
  lessons: string[]
  pre: string | null
  /** 缺口：lessons = 还差几篇（0..2）；pre = true 表示无 pre 材料 */
  missing: { lessons: number; pre: boolean }
}

/** 每周课文抽取目标数 */
export const WEEKLY_LESSON_TARGET = 2

/** ISO-8601 周键：先取本地日历日（避免时区/夏令时偏移），按「周四归属」计算 ISO 年与周数 */
export function isoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  const day = d.getUTCDay() || 7 // 周一=1 … 周日=7
  d.setUTCDate(d.getUTCDate() + 4 - day) // 移到本周四（ISO 归属日）
  const isoYear = d.getUTCFullYear()
  const yearStart = Date.UTC(isoYear, 0, 1)
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7)
  return `${isoYear}-W${String(week).padStart(2, '0')}`
}

/** 防御式取样：rng 返回越界/NaN 时收敛到合法下标（每次调用消费一次 rng） */
function pickIndex(length: number, rng: () => number): number {
  const value = rng()
  const bounded = Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0
  return Math.min(length - 1, Math.floor(bounded * length))
}

function classify(materials: readonly WeekDrawInput[]): {
  lessons: Map<string, string[]>
  pres: string[]
} {
  const lessons = new Map<string, string[]>()
  const pres: string[] = []
  for (const material of materials) {
    const category = normalizeCategory(material.category)
    if ((LESSON_CATEGORIES as readonly string[]).includes(category)) {
      const pool = lessons.get(category)
      if (pool) pool.push(material.id)
      else lessons.set(category, [material.id])
    } else if ((PRE_CATEGORIES as readonly string[]).includes(category)) {
      pres.push(material.id)
    }
  }
  return { lessons, pres }
}

/**
 * 抽本周题集：
 * - lessons：按 LESSON_CATEGORIES 顺序排列候选分类，逐个无放回抽取，直到 2 篇或池空；
 *   同一分类多材料时再抽 1 次（保证两课来自不同 lesson-N，且不会重复材料）。
 * - pre：pre-* 全部材料合并成一池抽 1 篇；旧值 'pre' 经归一化视同 pre-intro（可抽）。
 * - 旧值 'lesson' 归一化为 other，不参与抽题（R6）。
 */
export function drawWeekSet(materials: readonly WeekDrawInput[], rng: () => number): WeekDraw {
  const { lessons: lessonPools, pres } = classify(materials)

  const lessons: string[] = []
  const remaining = LESSON_CATEGORIES.filter((category) => lessonPools.has(category))
  while (lessons.length < WEEKLY_LESSON_TARGET && remaining.length > 0) {
    const [category] = remaining.splice(pickIndex(remaining.length, rng), 1)
    const pool = lessonPools.get(category as string) as string[]
    lessons.push(pool[pickIndex(pool.length, rng)] as string)
  }

  const pre = pres.length > 0 ? (pres[pickIndex(pres.length, rng)] as string) : null

  return {
    lessons,
    pre,
    missing: { lessons: WEEKLY_LESSON_TARGET - lessons.length, pre: pre === null }
  }
}
