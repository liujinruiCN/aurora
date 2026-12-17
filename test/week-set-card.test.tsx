// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { initI18n } from '../src/renderer/src/lib/i18n'
import type { MaterialEntry, RecordEntry } from '../src/shared/library'
import type { TranscriptDoc } from '../src/shared/transcript'
import type { WeekSet } from '../src/shared/weekset'
import { WeekSetCard } from '../src/renderer/src/modules/dashboard/components/week-set-card'

// 交接帮助函数整体 mock：卡片只关心「传参正确 + opened 后跳转」
vi.mock('../src/renderer/src/lib/handoff', () => ({
  needsMediaFor: (sourceType: string) =>
    sourceType === 'audio' || sourceType === 'video' || sourceType === 'tts',
  handoffToTeleprompter: vi.fn(async () => ({ opened: true, mediaLoaded: true }))
}))

import { handoffToTeleprompter } from '../src/renderer/src/lib/handoff'

const handoffMock = vi.mocked(handoffToTeleprompter)

const doc: TranscriptDoc = {
  version: 1,
  segments: [{ text: 'hello world', start: 0, end: 1, words: [] }]
}

function record(over: Partial<RecordEntry> = {}): RecordEntry {
  return {
    id: 'rec-a',
    materialId: 'mat-a',
    createdAt: '2026-12-17T09:00:00',
    sourcePath: 'D:/media/a.wav',
    sourceType: 'audio',
    mediaHash: 'mh',
    fingerprint: 'fp',
    engine: 'whisper-base',
    language: 'en',
    durationMs: 61000,
    wordCount: 120,
    transcriptId: 'rec-a',
    status: 'ready',
    title: 'Take A',
    ...over
  }
}

function material(over: Partial<MaterialEntry> = {}): MaterialEntry {
  return { id: 'mat-a', category: 'lesson-1', title: 'Lesson A', activeRecordId: 'rec-a', ...over }
}

interface Fixtures {
  set: WeekSet
  materials: MaterialEntry[]
  records: RecordEntry[]
  redraw?: WeekSet
}

const WEEK: WeekSet = { week: '2026-W51', lessons: [], pre: null, createdAt: 1 }

/** 本周任务卡消费的 Aurora API 子集 */
function stubAurora(fixtures: Fixtures) {
  const aurora = {
    week: {
      get: vi.fn(async () => ({ ...fixtures.set })),
      redraw: vi.fn(async () => ({ ...(fixtures.redraw ?? fixtures.set) }))
    },
    library: {
      list: vi.fn(async () => ({
        records: fixtures.records.map((item) => ({ ...item })),
        materials: fixtures.materials.map((item) => ({ ...item }))
      })),
      getTranscript: vi.fn(async (): Promise<TranscriptDoc | null> => doc)
    }
  }
  ;(window as unknown as { aurora: unknown }).aurora = aurora
  return aurora
}

function renderCard(): void {
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<WeekSetCard />} />
        <Route path="/teleprompter" element={<div data-testid="tp-route" />} />
        <Route path="/records" element={<div data-testid="records-route" />} />
      </Routes>
    </MemoryRouter>
  )
}

function fullFixtures(): Fixtures {
  return {
    set: { ...WEEK, lessons: ['mat-a', 'mat-b'], pre: 'mat-p' },
    materials: [
      material({ id: 'mat-a', title: 'Lesson A', activeRecordId: 'rec-a' }),
      material({ id: 'mat-b', category: 'lesson-2', title: 'Lesson B', activeRecordId: 'rec-b' }),
      material({ id: 'mat-p', category: 'pre-intro', title: 'Pre Intro', activeRecordId: 'rec-p' })
    ],
    records: [
      record({ id: 'rec-a', materialId: 'mat-a' }),
      record({ id: 'rec-b', materialId: 'mat-b', sourcePath: 'D:/media/b.wav' }),
      record({ id: 'rec-p', materialId: 'mat-p', sourceType: 'text', sourcePath: 'D:/text/p.txt' })
    ]
  }
}

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  handoffMock.mockClear()
})

describe('WeekSetCard', () => {
  it('完整集合：渲染 2 课 + 1 pre 标题与周键，无缺口提示', async () => {
    stubAurora(fullFixtures())
    renderCard()

    const lessons = await screen.findAllByTestId('week-row-lesson')
    expect(lessons).toHaveLength(2)
    expect(lessons[0]).toHaveTextContent('Lesson A')
    expect(lessons[1]).toHaveTextContent('Lesson B')
    const pre = screen.getByTestId('week-row-pre')
    expect(pre).toHaveTextContent('Pre Intro')
    expect(screen.getByTestId('week-set-card')).toHaveTextContent('2026-W51')
    expect(screen.queryByTestId('week-shortage-lessons')).toBeNull()
    expect(screen.queryByTestId('week-shortage-pre')).toBeNull()
  })

  it('点击材料行：查 activeRecordId 的正文 → handoff（真实记录）→ 跳提词器', async () => {
    const aurora = stubAurora(fullFixtures())
    renderCard()

    fireEvent.click(await screen.findByText('Lesson B'))

    // 交接链是异步的：先等导航落定，再核对传参
    expect(await screen.findByTestId('tp-route')).toBeInTheDocument()
    expect(aurora.library.getTranscript).toHaveBeenCalledWith('rec-b')
    expect(handoffMock).toHaveBeenCalledTimes(1)
    const [handoffRecord, handoffDoc] = handoffMock.mock.calls[0] ?? []
    expect(handoffRecord).toEqual(
      expect.objectContaining({ sourceType: 'audio', sourcePath: 'D:/media/b.wav' })
    )
    expect(handoffDoc).toEqual(doc)
  })

  it('材料不足：显示还需课文数 / pre 提示，去记录页分类按钮跳转 /records', async () => {
    stubAurora({
      set: { ...WEEK, lessons: ['mat-a'], pre: null },
      materials: [material({ id: 'mat-a', title: 'Lesson A' })],
      records: [record({ id: 'rec-a', materialId: 'mat-a' })]
    })
    renderCard()

    expect(await screen.findByTestId('week-shortage-lessons')).toHaveTextContent(
      '材料不足：还需要 1 篇课文'
    )
    expect(screen.getByTestId('week-shortage-pre')).toHaveTextContent('1 篇 pre')
    fireEvent.click(screen.getByTestId('week-go-categorize'))
    expect(await screen.findByTestId('records-route')).toBeInTheDocument()
  })

  it('已删除材料：行禁用并提示可重抽，点击不触发交接', async () => {
    const aurora = stubAurora({
      set: { ...WEEK, lessons: ['gone', 'mat-b'], pre: null },
      materials: [material({ id: 'mat-b', category: 'lesson-2', title: 'Lesson B' })],
      records: [record({ id: 'rec-b', materialId: 'mat-b' })]
    })
    renderCard()

    const removed = await screen.findByTestId('week-row-removed')
    expect(removed).toHaveTextContent('材料已删除')
    expect(removed).toHaveTextContent('重抽')
    expect(removed).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(removed)
    expect(aurora.library.getTranscript).not.toHaveBeenCalled()
    expect(handoffMock).not.toHaveBeenCalled()
    // 另一篇正常行仍可点击
    expect(await screen.findAllByTestId('week-row-lesson')).toHaveLength(1)
  })

  it('重抽两步确认：首次点击不调用，确认后调用 week.redraw 并渲染新集合', async () => {
    const aurora = stubAurora({
      set: { ...WEEK, lessons: ['mat-a'], pre: null },
      materials: [
        material({ id: 'mat-a', title: 'Lesson A' }),
        material({ id: 'mat-b', category: 'lesson-2', title: 'Lesson B', activeRecordId: 'rec-b' }),
        material({ id: 'mat-p', category: 'pre-intro', title: 'Pre Intro', activeRecordId: 'rec-p' })
      ],
      records: [record({ id: 'rec-a', materialId: 'mat-a' })],
      redraw: { week: '2026-W51', lessons: ['mat-b'], pre: 'mat-p', createdAt: 2 }
    })
    renderCard()

    fireEvent.click(await screen.findByTestId('week-redraw'))
    expect(aurora.week.redraw).not.toHaveBeenCalled()
    const confirm = screen.getByTestId('week-redraw-confirm')
    expect(confirm).toHaveTextContent('确认重抽')

    fireEvent.click(confirm)
    expect(aurora.week.redraw).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Lesson B')).toBeInTheDocument()
    expect(screen.getByText('Pre Intro')).toBeInTheDocument()
    expect(screen.getByTestId('week-redraw')).toBeInTheDocument()
  })

  it('activeRecordId 悬空（记录缺失）：不调用交接，显示错误提示', async () => {
    const aurora = stubAurora({
      set: { ...WEEK, lessons: ['mat-a'], pre: null },
      materials: [material({ id: 'mat-a', title: 'Lesson A', activeRecordId: 'ghost' })],
      records: []
    })
    renderCard()

    fireEvent.click(await screen.findByText('Lesson A'))
    const error = await screen.findByTestId('week-error')
    expect(within(error).getByText('材料正文缺失，无法进入')).toBeInTheDocument()
    expect(aurora.library.getTranscript).not.toHaveBeenCalled()
    expect(handoffMock).not.toHaveBeenCalled()
  })

  it('存储集合全悬空且池非空：自动重抽一次并渲染新集合', async () => {
    const aurora = stubAurora({
      set: { ...WEEK, lessons: ['ghost-a', 'ghost-b'], pre: 'ghost-p' },
      materials: [
        material({ id: 'mat-b', category: 'lesson-2', title: 'Lesson B', activeRecordId: 'rec-b' }),
        material({ id: 'mat-p', category: 'pre-intro', title: 'Pre Intro', activeRecordId: 'rec-p' })
      ],
      records: [
        record({ id: 'rec-b', materialId: 'mat-b' }),
        record({ id: 'rec-p', materialId: 'mat-p', sourceType: 'text', sourcePath: 'D:/text/p.txt' })
      ],
      redraw: { week: '2026-W51', lessons: ['mat-b'], pre: 'mat-p', createdAt: 9 }
    })
    renderCard()

    // 新集合直接替换悬空集合：不出现「材料已删除」行
    expect(await screen.findByText('Lesson B')).toBeInTheDocument()
    expect(screen.getByText('Pre Intro')).toBeInTheDocument()
    expect(screen.queryByTestId('week-row-removed')).toBeNull()
    expect(aurora.week.redraw).toHaveBeenCalledTimes(1)
  })

  it('存储集合全悬空但抽题池为空：不自动重抽，保留已删除提示', async () => {
    const aurora = stubAurora({
      set: { ...WEEK, lessons: ['ghost-a'], pre: null },
      materials: [material({ id: 'mat-x', category: 'other', title: 'Other', activeRecordId: 'rec-x' })],
      records: [record({ id: 'rec-x', materialId: 'mat-x' })]
    })
    renderCard()

    expect(await screen.findByTestId('week-row-removed')).toBeInTheDocument()
    expect(aurora.week.redraw).not.toHaveBeenCalled()
  })
})
