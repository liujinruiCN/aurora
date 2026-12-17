import { describe, expect, it } from 'vitest'
import { drawWeekSet, isoWeekKey } from '../src/shared/weekset'

/** 依序返回预置值；耗尽后停留在最后一个（rng 每次抽取恰好消费一次） */
function sequenceRng(values: number[]): () => number {
  let index = 0
  return () => {
    const value = values[Math.min(index, values.length - 1)]
    index += 1
    return value ?? 0
  }
}

interface FixtureMaterial {
  id: string
  category: string
  title: string
}

/** 10 篇课文各 1 个材料 + 4 篇 pre 各 1 个材料 */
function fullLibrary(): FixtureMaterial[] {
  return [
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `l${i + 1}`,
      category: `lesson-${i + 1}`,
      title: `Lesson ${i + 1}`
    })),
    { id: 'p-intro', category: 'pre-intro', title: 'Intro' },
    { id: 'p-child', category: 'pre-childhood', title: 'Childhood' },
    { id: 'p-traffic', category: 'pre-traffic', title: 'Traffic' },
    { id: 'p-house', category: 'pre-house', title: 'House' }
  ]
}

describe('isoWeekKey（ISO-8601 周键）', () => {
  it('周日夜仍属本周（2026-W51），周一晨进入下一周（2026-W52）', () => {
    expect(isoWeekKey(new Date(2026, 11, 20, 23, 59))).toBe('2026-W51')
    expect(isoWeekKey(new Date(2026, 11, 21, 0, 1))).toBe('2026-W52')
  })

  it('年界：2027-01-01 属 2026-W53（跨年周归 ISO 年）；2027-01-03 夜仍 2026-W53，01-04 转 2027-W01', () => {
    expect(isoWeekKey(new Date(2027, 0, 1, 9))).toBe('2026-W53')
    expect(isoWeekKey(new Date(2027, 0, 3, 23))).toBe('2026-W53')
    expect(isoWeekKey(new Date(2027, 0, 4, 0, 30))).toBe('2027-W01')
  })

  it('年初归属上一 ISO 年：2025-12-29（周一）属 2026-W01；2026-01-01 属 2026-W01', () => {
    expect(isoWeekKey(new Date(2025, 11, 29, 9))).toBe('2026-W01')
    expect(isoWeekKey(new Date(2026, 0, 1, 9))).toBe('2026-W01')
  })

  it('周数补零两位（2026-01-05 → 2026-W02）', () => {
    expect(isoWeekKey(new Date(2026, 0, 5, 9))).toBe('2026-W02')
  })
})

describe('drawWeekSet（每周抽题纯函数）', () => {
  it('从 10 篇课文抽 2 篇不同 lesson-N + 1 篇 pre，无缺口', () => {
    const draw = drawWeekSet(fullLibrary(), sequenceRng([0, 0, 0, 0]))
    expect(draw).toEqual({
      lessons: ['l1', 'l2'],
      pre: 'p-intro',
      missing: { lessons: 0, pre: false }
    })
  })

  it('rng 取上界时命中末端且两课不重复（lesson-10 + lesson-9）', () => {
    const draw = drawWeekSet(fullLibrary(), sequenceRng([0.99, 0.99, 0.99, 0.99]))
    expect(draw.lessons).toEqual(['l10', 'l9'])
    expect(draw.pre).toBe('p-house')
    expect(draw.missing).toEqual({ lessons: 0, pre: false })
  })

  it('两课必然来自不同 lesson 分类（同一分类多材料只抽其一）', () => {
    const materials: FixtureMaterial[] = [
      { id: 'l1a', category: 'lesson-1', title: 'A' },
      { id: 'l1b', category: 'lesson-1', title: 'B' },
      { id: 'l2a', category: 'lesson-2', title: 'C' },
      { id: 'p1', category: 'pre-intro', title: 'P' }
    ]
    // 同分类内首抽（index 0）→ l1a；第二课只剩 lesson-2 → l2a
    const draw = drawWeekSet(materials, sequenceRng([0, 0, 0, 0]))
    expect(draw.lessons).toEqual(['l1a', 'l2a'])
    expect(new Set(draw.lessons).size).toBe(2)
  })

  it('rng 返回 1 或负数/NaN 时不越界（防御式取样）', () => {
    const ones = drawWeekSet(fullLibrary(), () => 1)
    expect(ones.lessons).toHaveLength(2)
    expect(ones.pre).not.toBeNull()
    const weird = drawWeekSet(fullLibrary(), () => Number.NaN)
    expect(weird.lessons).toHaveLength(2)
  })

  it('课文不足 2 篇：减少数量并标记缺口，不抛错', () => {
    const materials: FixtureMaterial[] = [
      { id: 'only', category: 'lesson-4', title: 'Only' },
      { id: 'p1', category: 'pre-traffic', title: 'P' }
    ]
    const draw = drawWeekSet(materials, sequenceRng([0, 0, 0]))
    expect(draw.lessons).toEqual(['only'])
    expect(draw.pre).toBe('p1')
    expect(draw.missing).toEqual({ lessons: 1, pre: false })
  })

  it('无课文：lessons 为空且缺口 2；无 pre：pre=null 且缺口标记', () => {
    const noLessons = drawWeekSet([{ id: 'p1', category: 'pre-house', title: 'P' }], sequenceRng([0]))
    expect(noLessons.lessons).toEqual([])
    expect(noLessons.pre).toBe('p1')
    expect(noLessons.missing).toEqual({ lessons: 2, pre: false })

    const noPre = drawWeekSet([{ id: 'l1', category: 'lesson-1', title: 'L' }], sequenceRng([0, 0]))
    expect(noPre.pre).toBeNull()
    expect(noPre.missing).toEqual({ lessons: 1, pre: true })
  })

  it('空库：全部缺口，不抛错', () => {
    const draw = drawWeekSet([], sequenceRng([0]))
    expect(draw).toEqual({ lessons: [], pre: null, missing: { lessons: 2, pre: true } })
  })

  it('旧值兼容：lesson 归入 other（不参与抽题），pre 视同 pre-intro（可抽）', () => {
    const materials: FixtureMaterial[] = [
      { id: 'old-lesson', category: 'lesson', title: 'Old lesson' },
      { id: 'old-pre', category: 'pre', title: 'Old pre' }
    ]
    const draw = drawWeekSet(materials, sequenceRng([0, 0]))
    expect(draw.lessons).toEqual([])
    expect(draw.missing).toEqual({ lessons: 2, pre: false })
    expect(draw.pre).toBe('old-pre')
  })
})
