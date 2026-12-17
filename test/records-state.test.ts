import { describe, expect, it } from 'vitest'
import type { MaterialEntry, RecordEntry } from '../src/shared/library'
import {
  buildRows,
  filterRows,
  formatCreatedAt
} from '../src/renderer/src/state/records'

let seq = 0

function record(over: Partial<RecordEntry> = {}): RecordEntry {
  seq += 1
  return {
    id: `rec-${seq}`,
    materialId: 'mat-1',
    createdAt: '2026-12-17T09:00:00',
    sourcePath: `D:/media/file-${seq}.wav`,
    sourceType: 'audio',
    mediaHash: `mh-${seq}`,
    fingerprint: 'fp',
    engine: 'whisper-base',
    language: 'en',
    durationMs: 61000,
    wordCount: 120,
    transcriptId: `rec-${seq}`,
    status: 'ready',
    title: `Take ${seq}`,
    ...over
  }
}

function material(over: Partial<MaterialEntry> = {}): MaterialEntry {
  return { id: 'mat-1', category: 'other', title: 'Material', activeRecordId: 'rec-1', ...over }
}

describe('buildRows', () => {
  it('按 createdAt 倒序排列并关联材料', () => {
    const older = record({ id: 'a', createdAt: '2026-12-16T08:00:00', materialId: 'mat-a' })
    const newer = record({ id: 'b', createdAt: '2026-12-18T10:30:00', materialId: 'mat-b' })
    const middle = record({ id: 'c', createdAt: '2026-12-17T09:00:00', materialId: 'mat-a' })
    const rows = buildRows([older, newer, middle], [
      material({ id: 'mat-a', activeRecordId: 'c' }),
      material({ id: 'mat-b', activeRecordId: 'b' })
    ])
    expect(rows.map((row) => row.record.id)).toEqual(['b', 'c', 'a'])
    expect(rows[0]?.material?.id).toBe('mat-b')
    expect(rows[1]?.material?.id).toBe('mat-a')
  })

  it('同材料多条：最早一条为首录，其余同文重录（siblingCount 含自身）', () => {
    const first = record({ id: 'a', createdAt: '2026-12-17T09:00:00', materialId: 'mat-1' })
    const dup = record({ id: 'b', createdAt: '2026-12-18T09:00:00', materialId: 'mat-1' })
    const solo = record({ id: 'c', createdAt: '2026-12-18T10:00:00', materialId: 'mat-2' })
    const rows = buildRows([first, dup, solo], [
      material(),
      material({ id: 'mat-2', activeRecordId: 'c' })
    ])
    const byId = new Map(rows.map((row) => [row.record.id, row]))
    expect(byId.get('a')).toMatchObject({ siblingCount: 2, isFirstOfMaterial: true })
    expect(byId.get('b')).toMatchObject({ siblingCount: 2, isFirstOfMaterial: false })
    expect(byId.get('c')).toMatchObject({ siblingCount: 1, isFirstOfMaterial: true })
  })

  it('材料 activeRecordId 悬空（指向已删除记录）不抛错，记录仍完整构建', () => {
    const a = record({ id: 'a', materialId: 'mat-1' })
    const rows = buildRows([a], [material({ activeRecordId: 'ghost' })])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ siblingCount: 1, isFirstOfMaterial: true })
    expect(rows[0]?.material?.activeRecordId).toBe('ghost')
  })

  it('材料缺失（索引损坏）时 material=null，不抛错', () => {
    const a = record({ id: 'a', materialId: 'orphan' })
    const rows = buildRows([a], [])
    expect(rows[0]?.material).toBeNull()
  })

  it('断链：audio/video 源探测为不存在才置 broken；未知探测结果视为存在', () => {
    const audioBroken = record({ id: 'a', sourceType: 'audio', sourcePath: 'D:/gone.wav' })
    const audioUnknown = record({ id: 'b', sourceType: 'audio', sourcePath: 'D:/unknown.wav' })
    const textGone = record({ id: 'c', sourceType: 'text', sourcePath: 'D:/gone.txt' })
    const imageGone = record({ id: 'd', sourceType: 'image', sourcePath: 'D:/gone.png' })
    const rows = buildRows([audioBroken, audioUnknown, textGone, imageGone], [material()], {
      'D:/gone.wav': false,
      'D:/gone.txt': false,
      'D:/gone.png': false
    })
    const byId = new Map(rows.map((row) => [row.record.id, row]))
    expect(byId.get('a')?.broken).toBe(true)
    expect(byId.get('b')?.broken).toBe(false)
    expect(byId.get('c')?.broken).toBe(false)
    expect(byId.get('d')?.broken).toBe(false)
  })
})

describe('filterRows', () => {
  const rows = buildRows(
    [
      record({ id: 'rec-alpha', title: 'Intro Lesson', materialId: 'm1' }),
      record({ id: 'rec-beta', title: 'Solo Talk', materialId: 'm2' })
    ],
    [material({ id: 'm1', activeRecordId: 'rec-alpha' }), material({ id: 'm2', activeRecordId: 'rec-beta' })]
  )

  it('空查询返回全部；按标题/记录 id 过滤，大小写不敏感', () => {
    expect(filterRows(rows, '')).toHaveLength(2)
    expect(filterRows(rows, '   ')).toHaveLength(2)
    expect(filterRows(rows, 'INTRO').map((row) => row.record.id)).toEqual(['rec-alpha'])
    expect(filterRows(rows, 'rec-BETA').map((row) => row.record.id)).toEqual(['rec-beta'])
    expect(filterRows(rows, 'nothing')).toEqual([])
  })
})

describe('formatCreatedAt', () => {
  it('ISO 时间 → YYYY-MM-DD HH:mm（本地时区，分钟补零）', () => {
    expect(formatCreatedAt('2026-12-18T10:30:45')).toBe('2026-12-18 10:30')
    expect(formatCreatedAt('2026-01-02T03:04:05')).toBe('2026-01-02 03:04')
  })

  it('非法输入原样返回', () => {
    expect(formatCreatedAt('not-a-date')).toBe('not-a-date')
  })
})
