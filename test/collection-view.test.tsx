// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { initI18n } from '../src/renderer/src/lib/i18n'
import type { MaterialEntry, RecordEntry } from '../src/shared/library'
import { useRecordsStore } from '../src/renderer/src/state/records'
import { useToastStore } from '../src/renderer/src/state/toast'
import RecordsPage from '../src/renderer/src/modules/records/page'

vi.mock('../src/renderer/src/lib/handoff', () => ({
  needsMediaFor: () => false,
  handoffToTeleprompter: vi.fn(async () => ({ opened: true, mediaLoaded: true }))
}))

/**
 * 分类管理（Plan 6 T8 / issue #7）页面级测试：
 * 3 个材料 / 4 条记录（mat-1 有 2 条），其中 mat-3 使用旧分类值 'pre'（读取归一化为 pre-intro）。
 */
function makeFixtures(): { records: RecordEntry[]; materials: MaterialEntry[] } {
  const base = {
    sourceType: 'audio' as const,
    mediaHash: 'mh',
    fingerprint: 'fp',
    engine: 'whisper-base',
    language: 'en',
    durationMs: 61000,
    wordCount: 120,
    status: 'ready' as const
  }
  return {
    records: [
      {
        ...base,
        id: 'rec-1',
        materialId: 'mat-1',
        createdAt: '2026-12-17T09:00:00',
        sourcePath: 'D:/media/intro-1.wav',
        transcriptId: 'rec-1',
        title: 'Intro take 1'
      },
      {
        ...base,
        id: 'rec-2',
        materialId: 'mat-1',
        createdAt: '2026-12-18T10:30:00',
        sourcePath: 'D:/media/intro-2.wav',
        transcriptId: 'rec-2',
        title: 'Intro take 2'
      },
      {
        ...base,
        id: 'rec-3',
        materialId: 'mat-2',
        createdAt: '2026-12-16T08:00:00',
        sourcePath: 'D:/text/solo.txt',
        sourceType: 'text',
        transcriptId: 'rec-3',
        title: 'Solo talk'
      },
      {
        ...base,
        id: 'rec-4',
        materialId: 'mat-3',
        createdAt: '2026-12-15T08:00:00',
        sourcePath: 'D:/media/house.wav',
        transcriptId: 'rec-4',
        title: 'Dream house'
      }
    ],
    materials: [
      { id: 'mat-1', category: 'other', title: 'Intro', activeRecordId: 'rec-2' },
      { id: 'mat-2', category: 'lesson-3', title: 'Solo talk', activeRecordId: 'rec-3' },
      { id: 'mat-3', category: 'pre', title: 'Dream house', activeRecordId: 'rec-4' }
    ]
  }
}

/** 记录页 + 分类管理消费的 Aurora API 子集 */
function stubAurora() {
  const fixtures = makeFixtures()
  const aurora = {
    library: {
      list: vi.fn(async () => ({
        records: fixtures.records.map((record) => ({ ...record })),
        materials: fixtures.materials.map((material) => ({ ...material }))
      })),
      sourceStatus: vi.fn(async (paths: string[]) => paths.map(() => true)),
      getTranscript: vi.fn(async () => null),
      setCategory: vi.fn(async (materialId: string, category: string) => ({
        ...(fixtures.materials.find((material) => material.id === materialId) as MaterialEntry),
        category: category as MaterialEntry['category']
      })),
      removeRecord: vi.fn(async () => ({ removedFiles: 0 })),
      revealSource: vi.fn(async () => undefined)
    }
  }
  ;(window as unknown as { aurora: unknown }).aurora = aurora
  return aurora
}

function resetStore(): void {
  useRecordsStore.setState({
    loading: false,
    records: [],
    materials: [],
    sourceExists: {},
    error: null,
    search: ''
  })
}

function renderPage(): void {
  render(
    <MemoryRouter initialEntries={['/records']}>
      <Routes>
        <Route path="/records" element={<RecordsPage />} />
        <Route path="/teleprompter" element={<div data-testid="tp-route" />} />
      </Routes>
    </MemoryRouter>
  )
}

/** 进入分类管理视图（先等待列表加载完毕） */
async function openCollect(): Promise<void> {
  renderPage()
  await waitFor(() => expect(screen.getAllByTestId('record-row')).toHaveLength(4))
  fireEvent.click(screen.getByTestId('records-tab-collect'))
  await waitFor(() => expect(screen.getByTestId('collect-view')).toBeInTheDocument())
}

function railItem(category: string): HTMLElement {
  const item = screen
    .getAllByTestId('collect-rail-item')
    .find((element) => element.getAttribute('data-category') === category)
  if (!item) throw new Error(`rail item not found: ${category}`)
  return item
}

function cardFor(materialId: string): HTMLElement {
  const card = screen
    .getAllByTestId('collect-card')
    .find((element) => element.getAttribute('data-material-id') === materialId)
  if (!card) throw new Error(`card not found: ${materialId}`)
  return card
}

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  stubAurora()
  resetStore()
  useToastStore.setState({ message: null })
})

describe('记录页 tabs', () => {
  it('默认列表 tab；切换分类管理显示收藏夹视图，再切回列表恢复行', async () => {
    renderPage()
    await waitFor(() => expect(screen.getAllByTestId('record-row')).toHaveLength(4))
    expect(screen.getByTestId('records-tab-list')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('records-tab-collect')).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByTestId('records-search')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('records-tab-collect'))
    expect(screen.getByTestId('collect-view')).toBeInTheDocument()
    expect(screen.queryByTestId('record-row')).not.toBeInTheDocument()
    expect(screen.queryByTestId('records-search')).not.toBeInTheDocument()
    expect(screen.getByTestId('records-tab-collect')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('records-tab-list')).toHaveAttribute('aria-selected', 'false')

    fireEvent.click(screen.getByTestId('records-tab-list'))
    expect(screen.getAllByTestId('record-row')).toHaveLength(4)
    expect(screen.queryByTestId('collect-view')).not.toBeInTheDocument()
  })
})

describe('分类管理 · 分类栏', () => {
  it('全部材料计数 + 15 个分类（其他优先，旧值 pre 归一化），0 计数分类保留', async () => {
    await openCollect()

    expect(within(screen.getByTestId('collect-rail-all')).getByTestId('collect-rail-count')).toHaveTextContent(
      '3'
    )
    const items = screen.getAllByTestId('collect-rail-item')
    expect(items).toHaveLength(15)
    expect(items[0]).toHaveAttribute('data-category', 'other')

    expect(within(railItem('other')).getByTestId('collect-rail-count')).toHaveTextContent('1')
    expect(within(railItem('lesson-3')).getByTestId('collect-rail-count')).toHaveTextContent('1')
    // 材料 mat-3 的旧分类值 'pre' 归一化为 pre-intro
    expect(within(railItem('pre-intro')).getByTestId('collect-rail-count')).toHaveTextContent('1')
    expect(within(railItem('pre-house')).getByTestId('collect-rail-count')).toHaveTextContent('0')
    expect(within(railItem('lesson-1')).getByTestId('collect-rail-count')).toHaveTextContent('0')
  })

  it('卡片展示标题、记录数/最近时间、分类 chip；旧分类值按归一化显示', async () => {
    await openCollect()

    expect(screen.getAllByTestId('collect-card')).toHaveLength(3)
    // mat-1 有 2 条记录，最近一条 12-18 10:30
    expect(within(cardFor('mat-1')).getByTestId('collect-card-title')).toHaveTextContent('Intro')
    expect(within(cardFor('mat-1')).getByTestId('collect-card-meta')).toHaveTextContent(
      '2 条记录 · 2026-12-18 10:30'
    )
    expect(within(cardFor('mat-1')).getByTestId('collect-card-category')).toHaveTextContent('未分类')
    expect(within(cardFor('mat-2')).getByTestId('collect-card-category')).toHaveTextContent('课文 3')
    expect(within(cardFor('mat-3')).getByTestId('collect-card-category')).toHaveTextContent(
      'Pre · 自我介绍'
    )
  })

  it('点击分类筛选网格：其他 / Pre · 自我介绍 / 全部材料', async () => {
    await openCollect()

    fireEvent.click(railItem('other'))
    expect(screen.getAllByTestId('collect-card')).toHaveLength(1)
    expect(cardFor('mat-1')).toBeInTheDocument()

    fireEvent.click(railItem('pre-intro'))
    expect(screen.getAllByTestId('collect-card')).toHaveLength(1)
    expect(cardFor('mat-3')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('collect-rail-all'))
    expect(screen.getAllByTestId('collect-card')).toHaveLength(3)
  })
})

describe('分类管理 · 移动', () => {
  it('多选卡片 → 应用：每个材料（按 materialId 去重）顺序调用 setCategory，重新加载并 toast', async () => {
    const aurora = stubAurora()
    await openCollect()

    // mat-1 有 2 条记录但只有 1 张卡片：点击卡片/复选框都能选中
    fireEvent.click(cardFor('mat-1'))
    expect(within(cardFor('mat-1')).getByTestId('collect-check')).toBeChecked()
    fireEvent.click(cardFor('mat-2'))
    expect(within(cardFor('mat-2')).getByTestId('collect-check')).toBeChecked()
    expect(screen.getByTestId('collect-selected-count')).toHaveTextContent('已选 2 项')

    fireEvent.change(screen.getByTestId('collect-target'), { target: { value: 'lesson-2' } })
    fireEvent.click(screen.getByTestId('collect-apply'))

    await waitFor(() => expect(aurora.library.setCategory).toHaveBeenCalledTimes(2))
    expect(aurora.library.setCategory).toHaveBeenNthCalledWith(1, 'mat-1', 'lesson-2')
    expect(aurora.library.setCategory).toHaveBeenNthCalledWith(2, 'mat-2', 'lesson-2')
    await waitFor(() => expect(aurora.library.list).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(useToastStore.getState().message).toBe('已移动 2 个材料'))

    // 应用完成后清空选择并复位目标（按钮回到禁用）
    expect(screen.getByTestId('collect-selected-count')).toHaveTextContent('已选 0 项')
    expect(screen.getByTestId('collect-target')).toHaveValue('')
    expect(screen.getByTestId('collect-apply')).toBeDisabled()
  })

  it('禁用态：未选材料应用/清空均禁用；已选但未选目标仅应用禁用；清空后复位', async () => {
    await openCollect()
    const apply = screen.getByTestId('collect-apply')
    const clear = screen.getByTestId('collect-clear')

    expect(apply).toBeDisabled()
    expect(clear).toBeDisabled()

    fireEvent.click(cardFor('mat-3'))
    expect(apply).toBeDisabled()
    expect(clear).toBeEnabled()

    fireEvent.change(screen.getByTestId('collect-target'), { target: { value: 'other' } })
    expect(apply).toBeEnabled()

    fireEvent.click(clear)
    expect(screen.getByTestId('collect-selected-count')).toHaveTextContent('已选 0 项')
    expect(within(cardFor('mat-3')).getByTestId('collect-check')).not.toBeChecked()
    expect(apply).toBeDisabled()
  })
})

describe('分类管理 · 空态', () => {
  it('筛选到 0 计数分类显示该分类空态', async () => {
    await openCollect()

    fireEvent.click(railItem('lesson-9'))
    expect(screen.queryByTestId('collect-card')).not.toBeInTheDocument()
    expect(screen.getByTestId('collect-empty-filter')).toHaveTextContent('该分类下暂无材料')
  })

  it('材料库为空显示全局空态（分类栏计数为 0）', async () => {
    const aurora = stubAurora()
    aurora.library.list.mockResolvedValueOnce({ records: [], materials: [] })

    renderPage()
    await waitFor(() => expect(screen.getByTestId('records-empty')).toBeInTheDocument())
    fireEvent.click(screen.getByTestId('records-tab-collect'))

    expect(screen.getByTestId('collect-empty')).toHaveTextContent('还没有可管理的材料')
    expect(screen.queryByTestId('collect-card')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('collect-rail-all')).getByTestId('collect-rail-count')).toHaveTextContent(
      '0'
    )
  })
})
