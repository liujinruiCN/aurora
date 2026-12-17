// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { initI18n } from '../src/renderer/src/lib/i18n'
import type { ActivitySummary, DayActivity } from '../src/shared/activity'
import type { RecordEntry } from '../src/shared/library'
import type { TranscriptDoc } from '../src/shared/transcript'
import { useStatsStore } from '../src/renderer/src/state/stats'
import CalendarPage from '../src/renderer/src/modules/calendar/page'

// 交接帮助函数整体 mock：页面只关心「传参正确 + opened 后跳转」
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

const pad = (value: number): string => String(value).padStart(2, '0')

/** 相对今天的本地日 key（与 heatmap.toDateKey 同规则） */
function dateKey(offsetDays: number): string {
  const now = new Date()
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 本月内既非今天也非昨天的日 key（保证无统计数据，用于空态断言） */
function emptyDateKey(): string {
  const now = new Date()
  for (let day = 1; day <= 28; day++) {
    const key = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(day)}`
    if (key !== dateKey(0) && key !== dateKey(-1)) return key
  }
  throw new Error('no empty day in current month')
}

/** 相对今天的本地时刻 → ISO 字符串（经 Date 往返后本地日不变） */
function isoAt(offsetDays: number, hour: number): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays, hour, 30).toISOString()
}

function makeSummary(): ActivitySummary {
  const today = dateKey(0)
  const yesterday = dateKey(-1)
  const days: Record<string, DayActivity> = {
    [today]: { date: today, recognitions: 2, practices: 1, points: 3 },
    [yesterday]: { date: yesterday, recognitions: 1, practices: 0, points: 1 }
  }
  return {
    days,
    totals: { recognitions: 3, practices: 1, points: 4, streakDays: 2 },
    generatedAt: 1
  }
}

function record(over: Partial<RecordEntry> = {}): RecordEntry {
  return {
    id: 'rec-today',
    materialId: 'mat-today',
    createdAt: isoAt(0, 9),
    sourcePath: 'D:/media/a.wav',
    sourceType: 'audio',
    mediaHash: 'mh',
    fingerprint: 'fp',
    engine: 'whisper-base',
    language: 'en',
    durationMs: 61000,
    wordCount: 120,
    transcriptId: 'rec-today',
    status: 'ready',
    title: 'Today Take',
    ...over
  }
}

function defaultRecords(): RecordEntry[] {
  return [
    record({ id: 'rec-today', title: 'Today Take', engine: 'whisper-base', createdAt: isoAt(0, 9) }),
    record({
      id: 'rec-yesterday',
      title: 'Yesterday Take',
      engine: 'text',
      sourceType: 'text',
      sourcePath: 'D:/text/y.txt',
      createdAt: isoAt(-1, 9)
    }),
    record({ id: 'rec-old', title: 'Old Take', engine: 'ocr', createdAt: isoAt(-3, 9) })
  ]
}

interface StubOptions {
  summary?: ActivitySummary
  records?: RecordEntry[]
  /** 正文回读结果；null = 正文缺失 */
  doc?: TranscriptDoc | null
}

/** 日历页消费的 Aurora API 子集 */
function stubAurora(options: StubOptions = {}) {
  const aurora = {
    activity: { summary: vi.fn(async () => options.summary ?? makeSummary()) },
    library: {
      list: vi.fn(async () => ({
        records: (options.records ?? defaultRecords()).map((item) => ({ ...item })),
        materials: []
      })),
      getTranscript: vi.fn(
        async (): Promise<TranscriptDoc | null> => ('doc' in options ? (options.doc ?? null) : doc)
      )
    }
  }
  ;(window as unknown as { aurora: unknown }).aurora = aurora
  return aurora
}

function renderPage(): void {
  render(
    <MemoryRouter initialEntries={['/calendar']}>
      <Routes>
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/teleprompter" element={<div data-testid="tp-route" />} />
      </Routes>
    </MemoryRouter>
  )
}

/** 等待统计加载落定（总积分 4 出现） */
async function waitSummary(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId('jar-points')).toHaveTextContent('4'))
}

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  useStatsStore.setState({ summary: null, loading: false, error: null })
  handoffMock.mockClear()
})

describe('CalendarPage', () => {
  it('默认选中今天：积分/识别/练习计数、当日记录与月历圆点', async () => {
    stubAurora()
    renderPage()
    expect(screen.getByTestId('calendar-page')).toBeInTheDocument()
    await waitSummary()

    expect(screen.getByTestId('jar-slot')).toHaveAttribute('data-points', '4')
    expect(screen.getByTestId('day-detail-date')).toHaveTextContent(dateKey(0))
    expect(screen.getByTestId('day-detail-recognitions')).toHaveTextContent('2')
    expect(screen.getByTestId('day-detail-practices')).toHaveTextContent('1')

    // 当日 records：仅今天一条（标题 + 引擎 + 进入按钮）
    const rows = await screen.findAllByTestId('day-record-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('Today Take')
    expect(rows[0]).toHaveTextContent('whisper-base')

    // 年热力图：今日选中；月历：今日高亮 + 点数圆点 + 小号点数字样 + 完整日期/计数 title
    expect(screen.getByTestId(`heat-cell-${dateKey(0)}`)).toHaveAttribute('aria-pressed', 'true')
    const monthCell = screen.getByTestId(`month-cell-${dateKey(0)}`)
    expect(monthCell).toHaveAttribute('data-today', 'true')
    expect(monthCell).toHaveAttribute('data-points', '3')
    expect(monthCell).toHaveAttribute(
      'title',
      `${dateKey(0)} · 积分 3 · 识别 2 · 练习 1`
    )
    expect(screen.getByTestId(`month-dot-${dateKey(0)}`)).toBeInTheDocument()
    expect(screen.getByTestId(`month-points-${dateKey(0)}`)).toHaveTextContent('3')
    // 昨天若与今天同月，也有小号点数（跨月首日无该格）
    if (dateKey(-1).startsWith(dateKey(0).slice(0, 7))) {
      expect(screen.getByTestId(`month-points-${dateKey(-1)}`)).toHaveTextContent('1')
    }
  })

  it('点击热力日格切换详情：计数与当日记录联动', async () => {
    stubAurora()
    renderPage()
    await waitSummary()

    fireEvent.click(screen.getByTestId(`heat-cell-${dateKey(-1)}`))
    expect(screen.getByTestId('day-detail-date')).toHaveTextContent(dateKey(-1))
    expect(screen.getByTestId('day-detail-recognitions')).toHaveTextContent('1')
    expect(screen.getByTestId('day-detail-practices')).toHaveTextContent('0')

    const rows = await screen.findAllByTestId('day-record-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('Yesterday Take')
    expect(screen.getByTestId(`heat-cell-${dateKey(-1)}`)).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId(`heat-cell-${dateKey(0)}`)).toHaveAttribute('aria-pressed', 'false')
  })

  it('月历点日驱动选中：详情切换为空态、热力环联动', async () => {
    const now = new Date()
    const candidateDay = now.getDate() === 1 ? 2 : 1
    const target = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(candidateDay)}`
    stubAurora()
    renderPage()
    await waitSummary()

    fireEvent.click(screen.getByTestId(`month-cell-${target}`))
    expect(screen.getByTestId('day-detail-date')).toHaveTextContent(target)
    expect(screen.getByTestId('day-detail-recognitions')).toHaveTextContent('0')
    expect(screen.getByTestId('day-detail-practices')).toHaveTextContent('0')
    expect(await screen.findByTestId('day-empty')).toBeInTheDocument()
    expect(screen.getByTestId(`heat-cell-${target}`)).toHaveAttribute('aria-pressed', 'true')
    // 无点数的日格不显示小号点数字样
    expect(screen.queryByTestId(`month-points-${emptyDateKey()}`)).toBeNull()
  })

  it('统计加载失败：页面顶部错误行 + 重试按钮，重试成功后错误清除', async () => {
    const aurora = stubAurora()
    aurora.activity.summary.mockRejectedValueOnce(new Error('boom'))
    renderPage()

    const errorRow = await screen.findByTestId('calendar-stats-error')
    expect(errorRow).toHaveTextContent('统计数据加载失败：boom')
    const retry = screen.getByTestId('calendar-stats-retry')
    expect(retry).toHaveTextContent('重试')

    fireEvent.click(retry)
    await waitSummary()
    expect(screen.queryByTestId('calendar-stats-error')).toBeNull()
  })

  it('点击当日记录进入：getTranscript → handoff → 跳转提词器', async () => {
    const aurora = stubAurora()
    renderPage()

    const rows = await screen.findAllByTestId('day-record-row')
    fireEvent.click(within(rows[0]!).getByTestId('day-record-enter'))

    expect(await screen.findByTestId('tp-route')).toBeInTheDocument()
    expect(aurora.library.getTranscript).toHaveBeenCalledWith('rec-today')
    expect(handoffMock).toHaveBeenCalledTimes(1)
    const [handoffRecord, handoffDoc] = handoffMock.mock.calls[0] ?? []
    expect(handoffRecord).toEqual(expect.objectContaining({ id: 'rec-today', sourceType: 'audio' }))
    expect(handoffDoc).toEqual(doc)
  })

  it('正文缺失：内联提示且不跳转', async () => {
    stubAurora({ doc: null })
    renderPage()

    const rows = await screen.findAllByTestId('day-record-row')
    fireEvent.click(within(rows[0]!).getByTestId('day-record-enter'))

    expect(await screen.findByTestId('calendar-error')).toHaveTextContent('转写正文缺失，无法进入')
    expect(screen.queryByTestId('tp-route')).toBeNull()
    expect(handoffMock).not.toHaveBeenCalled()
  })
})
