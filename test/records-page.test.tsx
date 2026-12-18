// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { initI18n } from '../src/renderer/src/lib/i18n'
import type { MaterialEntry, RecordEntry } from '../src/shared/library'
import type { TranscriptDoc } from '../src/shared/transcript'
import { useRecordsStore } from '../src/renderer/src/state/records'
import { useToastStore } from '../src/renderer/src/state/toast'
import RecordsPage from '../src/renderer/src/modules/records/page'

// 交接帮助函数整体 mock：记录页只关心「传参正确 + opened 后跳转」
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

const BROKEN_PATH = 'D:/media/intro-1.wav'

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
        sourcePath: BROKEN_PATH,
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
        title: 'Intro take 2',
        durationMs: 65000,
        wordCount: 130
      },
      {
        ...base,
        id: 'rec-3',
        materialId: 'mat-2',
        createdAt: '2026-12-16T08:00:00',
        sourcePath: 'D:/text/solo.txt',
        sourceType: 'text',
        transcriptId: 'rec-3',
        title: 'Solo talk',
        wordCount: 40,
        outputs: ['D:/exports/solo.txt', 'D:/exports/solo.srt']
      }
    ],
    materials: [
      { id: 'mat-1', category: 'other', title: 'Intro', activeRecordId: 'rec-2' },
      { id: 'mat-2', category: 'lesson-3', title: 'Solo talk', activeRecordId: 'rec-3' }
    ]
  }
}

/** 记录页消费的 Aurora API 子集 */
function stubAurora() {
  const fixtures = makeFixtures()
  const aurora = {
    library: {
      list: vi.fn(async () => ({
        records: fixtures.records.map((record) => ({ ...record })),
        materials: fixtures.materials.map((material) => ({ ...material }))
      })),
      sourceStatus: vi.fn(async (paths: string[]) => paths.map((path) => path !== BROKEN_PATH)),
      getTranscript: vi.fn(async (): Promise<TranscriptDoc | null> => doc),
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

async function renderLoaded(): Promise<HTMLElement[]> {
  renderPage()
  await waitFor(() => expect(screen.getAllByTestId('record-row')).toHaveLength(3))
  return screen.getAllByTestId('record-row')
}

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  stubAurora()
  resetStore()
  useToastStore.setState({ message: null })
  handoffMock.mockClear()
  handoffMock.mockResolvedValue({ opened: true, mediaLoaded: true })
})

describe('RecordsPage 列表', () => {
  it('按时间倒序渲染行：标题/时间/引擎/时长/词数 + 首录、同文重录 ×2、断链徽标', async () => {
    const rows = await renderLoaded()

    // 排序：rec-2（12-18）→ rec-1（12-17）→ rec-3（12-16）
    expect(rows[0]).toHaveAttribute('data-record-id', 'rec-2')
    expect(rows[2]).toHaveAttribute('data-record-id', 'rec-3')

    const first = rows[0]!
    expect(within(first).getByTestId('record-title')).toHaveTextContent('Intro take 2')
    expect(within(first).getByTestId('record-created-at')).toHaveTextContent('2026-12-18 10:30')
    expect(within(first).getByTestId('record-engine')).toHaveTextContent('whisper-base')
    expect(within(first).getByTestId('record-duration')).toHaveTextContent('1:05')
    expect(within(first).getByTestId('record-words')).toHaveTextContent('130')
    // 同材料第 2 条（较晚）→ 同文重录 ×2；最早一条 → 首录
    expect(within(first).getByTestId('record-badge-dedupe')).toHaveTextContent('同文重录 ×2')
    expect(within(rows[1]!).getByTestId('record-badge-first')).toHaveTextContent('首录')
    // 单条材料无去重徽标
    expect(within(rows[2]!).queryByTestId('record-badge-dedupe')).not.toBeInTheDocument()
    expect(within(rows[2]!).queryByTestId('record-badge-first')).not.toBeInTheDocument()

    // 断链徽标只在被探测为缺失的 audio 行出现
    expect(within(rows[1]!).getByTestId('record-badge-broken')).toHaveTextContent('断链')
    expect(within(first).queryByTestId('record-badge-broken')).not.toBeInTheDocument()
    expect(within(rows[2]!).queryByTestId('record-badge-broken')).not.toBeInTheDocument()

    // 行内操作
    expect(within(first).getByTestId('record-enter')).toHaveTextContent('进入')
    expect(within(first).getByTestId('record-delete')).toHaveTextContent('删除')
  })

  it('材料 activeRecordId 悬空（指向已删除记录）时列表不崩', async () => {
    const aurora = stubAurora()
    const fixtures = makeFixtures()
    fixtures.materials[0] = { ...fixtures.materials[0]!, activeRecordId: 'ghost' }
    aurora.library.list.mockResolvedValueOnce({ records: fixtures.records, materials: fixtures.materials })

    const rows = await renderLoaded()
    expect(rows).toHaveLength(3)
    expect(within(rows[0]!).getByTestId('record-badge-dedupe')).toBeInTheDocument()
  })

  it('空库显示空态文案', async () => {
    const aurora = stubAurora()
    aurora.library.list.mockResolvedValueOnce({ records: [], materials: [] })
    renderPage()
    await waitFor(() =>
      expect(screen.getByTestId('records-empty')).toHaveTextContent('还没有识别记录')
    )
    expect(screen.queryByTestId('record-row')).not.toBeInTheDocument()
  })

  it('搜索框按标题/记录 id 过滤（大小写不敏感），无匹配显示提示', async () => {
    await renderLoaded()
    const search = screen.getByTestId('records-search')

    fireEvent.change(search, { target: { value: 'intro' } })
    expect(screen.getAllByTestId('record-row')).toHaveLength(2)

    fireEvent.change(search, { target: { value: 'REC-3' } })
    const rows = screen.getAllByTestId('record-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveAttribute('data-record-id', 'rec-3')

    fireEvent.change(search, { target: { value: 'nothing' } })
    expect(screen.queryByTestId('record-row')).not.toBeInTheDocument()
    expect(screen.getByTestId('records-empty-search')).toHaveTextContent('没有匹配的记录')
  })
})

describe('RecordsPage 操作', () => {
  it('删除记录：两步确认，取消不调用，确认后 removeRecord(deleteFiles=false) + 重新加载 + toast', async () => {
    const aurora = stubAurora()
    const rows = await renderLoaded()
    const row = rows[2]! // rec-3

    fireEvent.click(within(row).getByTestId('record-delete'))
    expect(within(row).getByTestId('record-delete-confirm')).toHaveTextContent('确认删除')
    fireEvent.click(within(row).getByTestId('record-delete-cancel'))
    expect(within(row).getByTestId('record-delete')).toBeInTheDocument()
    expect(aurora.library.removeRecord).not.toHaveBeenCalled()

    fireEvent.click(within(row).getByTestId('record-delete'))
    fireEvent.click(within(row).getByTestId('record-delete-confirm'))
    await waitFor(() =>
      expect(aurora.library.removeRecord).toHaveBeenCalledWith('rec-3', false)
    )
    await waitFor(() => expect(aurora.library.list).toHaveBeenCalledTimes(2))
    expect(useToastStore.getState().message).toBe('已删除记录')
  })

  it('确认卡勾选「同时删除本地导出文件」：默认不勾，勾选后 removeRecord(deleteFiles=true) 并 toast 清理数', async () => {
    const aurora = stubAurora()
    // rec-3 带 2 个 outputs；勾选删除时主进程返回 outputs+transcript 共 3 个文件
    aurora.library.removeRecord.mockResolvedValueOnce({ removedFiles: 3 })
    const rows = await renderLoaded()
    const row = rows[2]! // rec-3

    fireEvent.click(within(row).getByTestId('record-delete'))
    const checkbox = within(row).getByTestId('record-del-files') as HTMLInputElement
    expect(checkbox).not.toBeChecked()
    // 标签携带该记录导出文件数
    expect(checkbox.closest('label')).toHaveTextContent('同时删除本地导出文件（2 个）')

    fireEvent.click(within(row).getByTestId('record-delete-cancel'))
    fireEvent.click(within(row).getByTestId('record-delete'))
    // 取消后再次进入确认态，勾选状态重置为默认不勾
    expect(within(row).getByTestId('record-del-files')).not.toBeChecked()

    fireEvent.click(within(row).getByTestId('record-del-files'))
    expect(within(row).getByTestId('record-del-files')).toBeChecked()
    fireEvent.click(within(row).getByTestId('record-delete-confirm'))
    await waitFor(() =>
      expect(aurora.library.removeRecord).toHaveBeenCalledWith('rec-3', true)
    )
    await waitFor(() => expect(useToastStore.getState().message).toBe('已删除记录，并清理 3 个本地文件'))
  })

  it('无 outputs 的旧记录：确认卡仍可勾选，仅清理转写文件（计数为 1）', async () => {
    const aurora = stubAurora()
    aurora.library.removeRecord.mockResolvedValueOnce({ removedFiles: 1 })
    const rows = await renderLoaded()
    const row = rows[0]! // rec-2（无 outputs）

    fireEvent.click(within(row).getByTestId('record-delete'))
    const checkbox = within(row).getByTestId('record-del-files') as HTMLInputElement
    expect(checkbox.closest('label')).toHaveTextContent('同时删除本地导出文件（0 个）')
    fireEvent.click(checkbox)
    fireEvent.click(within(row).getByTestId('record-delete-confirm'))
    await waitFor(() =>
      expect(aurora.library.removeRecord).toHaveBeenCalledWith('rec-2', true)
    )
    await waitFor(() => expect(useToastStore.getState().message).toBe('已删除记录，并清理 1 个本地文件'))
  })

  it('分类下拉写材料：setCategory 后同材料多行的下拉同步更新', async () => {
    const aurora = stubAurora()
    const rows = await renderLoaded()
    const select = within(rows[0]!).getByTestId('record-category')
    expect(select).toHaveValue('other')

    fireEvent.change(select, { target: { value: 'lesson-3' } })
    await waitFor(() =>
      expect(aurora.library.setCategory).toHaveBeenCalledWith('mat-1', 'lesson-3')
    )
    await waitFor(() => {
      for (const row of screen.getAllByTestId('record-row')) {
        const element = within(row).queryByTestId('record-category')
        if (row.getAttribute('data-record-id') === 'rec-1' || row.getAttribute('data-record-id') === 'rec-2') {
          expect(element).toHaveValue('lesson-3')
        }
      }
    })
  })

  it('分类下拉渲染新枚举：10 课文 + 4 pre + 未分类（旧值不再作为选项）', async () => {
    const rows = await renderLoaded()
    const select = within(rows[0]!).getByTestId('record-category') as HTMLSelectElement
    const values = Array.from(select.querySelectorAll('option')).map((option) => option.value)
    expect(values).toEqual([
      'lesson-1',
      'lesson-2',
      'lesson-3',
      'lesson-4',
      'lesson-5',
      'lesson-6',
      'lesson-7',
      'lesson-8',
      'lesson-9',
      'lesson-10',
      'pre-intro',
      'pre-childhood',
      'pre-traffic',
      'pre-house',
      'other'
    ])
    const labels = Array.from(select.querySelectorAll('option')).map((option) => option.textContent)
    expect(labels[0]).toBe('课文 1')
    expect(labels[9]).toBe('课文 10')
    expect(labels[10]).toBe('Pre · 自我介绍')
    expect(labels[14]).toBe('未分类')
  })

  it('旧分类值读取映射：lesson 显示未分类(other)，pre 显示 pre-intro', async () => {
    const aurora = stubAurora()
    const fixtures = makeFixtures()
    fixtures.materials[0] = { ...fixtures.materials[0]!, category: 'lesson' }
    fixtures.materials[1] = { ...fixtures.materials[1]!, category: 'pre' }
    aurora.library.list.mockResolvedValueOnce({
      records: fixtures.records,
      materials: fixtures.materials
    })

    const rows = await renderLoaded()
    // mat-1（rec-1/rec-2）旧 lesson → other；mat-2（rec-3）旧 pre → pre-intro
    expect(within(rows[0]!).getByTestId('record-category')).toHaveValue('other')
    expect(within(rows[1]!).getByTestId('record-category')).toHaveValue('other')
    expect(within(rows[2]!).getByTestId('record-category')).toHaveValue('pre-intro')
  })

  it('进入：getTranscript → handoffToTeleprompter → 跳转提词器', async () => {
    const aurora = stubAurora()
    const rows = await renderLoaded()

    fireEvent.click(within(rows[0]!).getByTestId('record-enter'))
    await waitFor(() => expect(aurora.library.getTranscript).toHaveBeenCalledWith('rec-2'))
    await waitFor(() => expect(screen.getByTestId('tp-route')).toBeInTheDocument())
    expect(handoffMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'rec-2', sourcePath: 'D:/media/intro-2.wav' }),
      doc,
      expect.anything()
    )
  })

  it('进入：正文缺失（getTranscript=null）显示错误，不交接不跳转', async () => {
    const aurora = stubAurora()
    aurora.library.getTranscript.mockResolvedValueOnce(null)
    const rows = await renderLoaded()

    fireEvent.click(within(rows[2]!).getByTestId('record-enter'))
    await waitFor(() =>
      expect(screen.getByTestId('records-error')).toHaveTextContent('转写正文缺失，无法进入')
    )
    expect(handoffMock).not.toHaveBeenCalled()
    expect(screen.queryByTestId('tp-route')).not.toBeInTheDocument()
  })

  it('交接 opened=false（正文装载失败）时不跳转', async () => {
    stubAurora()
    handoffMock.mockResolvedValueOnce({ opened: false, mediaLoaded: true })
    const rows = await renderLoaded()

    fireEvent.click(within(rows[0]!).getByTestId('record-enter'))
    await waitFor(() => expect(handoffMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('tp-route')).not.toBeInTheDocument()
  })

  it('定位按钮仅在源文件存在时显示（断链行隐藏）', async () => {
    const aurora = stubAurora()
    const rows = await renderLoaded()

    expect(within(rows[0]!).getByTestId('record-reveal')).toBeInTheDocument()
    expect(within(rows[1]!).queryByTestId('record-reveal')).not.toBeInTheDocument()

    fireEvent.click(within(rows[0]!).getByTestId('record-reveal'))
    await waitFor(() =>
      expect(aurora.library.revealSource).toHaveBeenCalledWith('D:/media/intro-2.wav')
    )
  })
})
