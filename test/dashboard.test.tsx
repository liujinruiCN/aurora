// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { initI18n } from '../src/renderer/src/lib/i18n'
import type { ActivitySummary } from '../src/shared/activity'
import type { RecordEntry } from '../src/shared/library'
import { useStatsStore } from '../src/renderer/src/state/stats'
import DashboardPage from '../src/renderer/src/modules/dashboard/page'

/** 今日本地日 key（与 heatmap.toIsoDate 同规则） */
function todayKey(): string {
  const d = new Date()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

function makeSummary(): ActivitySummary {
  const today = todayKey()
  return {
    days: { [today]: { date: today, recognitions: 2, practices: 1, points: 3 } },
    totals: { recognitions: 42, practices: 8, points: 45, streakDays: 3 },
    generatedAt: 1
  }
}

function record(over: Partial<RecordEntry> = {}): RecordEntry {
  return {
    id: 'rec-1',
    materialId: 'mat-1',
    createdAt: '2026-12-17T09:00:00',
    sourcePath: 'D:/media/a.wav',
    sourceType: 'audio',
    mediaHash: 'mh',
    fingerprint: 'fp',
    engine: 'whisper-base',
    language: 'en',
    durationMs: 61000,
    wordCount: 120,
    transcriptId: 'rec-1',
    status: 'ready',
    title: 'Take 1',
    ...over
  }
}

/** 仪表盘消费的 Aurora API 子集（activity / library / week） */
function stubAurora(opts: { summary?: ActivitySummary; records?: RecordEntry[] } = {}) {
  const aurora = {
    activity: { summary: vi.fn(async () => opts.summary ?? makeSummary()) },
    library: {
      list: vi.fn(async () => ({
        records: (opts.records ?? []).map((item) => ({ ...item })),
        materials: []
      })),
      getTranscript: vi.fn(async () => null)
    },
    week: {
      get: vi.fn(async () => ({ week: '2026-W51', lessons: [], pre: null, createdAt: 1 })),
      redraw: vi.fn(async () => ({ week: '2026-W51', lessons: [], pre: null, createdAt: 2 }))
    }
  }
  ;(window as unknown as { aurora: unknown }).aurora = aurora
  return aurora
}

function resetStatsStore(): void {
  useStatsStore.setState({ summary: null, loading: false, error: null })
}

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  resetStatsStore()
})

describe('DashboardPage', () => {
  it('渲染问候、四项模块卡与空态', async () => {
    stubAurora({ summary: { days: {}, totals: { recognitions: 0, practices: 0, points: 0, streakDays: 0 }, generatedAt: 0 } })
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    )
    expect(screen.getByTestId('dash-greeting')).toBeInTheDocument()
    // 首次加载先出骨架，随后替换为三张统计卡
    expect(await screen.findByTestId('stat-total')).toBeInTheDocument()
    expect(screen.getByTestId('stat-streak')).toBeInTheDocument()
    expect(screen.getByTestId('stat-points')).toBeInTheDocument()
    expect(screen.getAllByTestId(/module-card-/)).toHaveLength(4)
    expect(screen.getByText('还没有练习记录，去识别一段音频开始吧。')).toBeInTheDocument()
    // 零数据：三张统计卡与星罐都是 0
    expect(within(screen.getByTestId('stat-total')).getByText('0')).toBeInTheDocument()
    expect(await screen.findByTestId('star-jar')).toHaveAttribute('data-points', '0')
  })

  it('首次加载统计条显示 3 卡骨架，加载完成后替换为真实统计卡', async () => {
    const aurora = stubAurora({})
    let settle!: (summary: ActivitySummary) => void
    aurora.activity.summary.mockImplementation(
      () => new Promise<ActivitySummary>((resolve) => (settle = resolve))
    )
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    )

    const skeleton = await screen.findByTestId('stats-skeleton')
    // 3 张骨架卡（统计条形状占位）
    expect(skeleton.children).toHaveLength(3)
    expect(screen.queryByTestId('stat-total')).toBeNull()

    await act(async () => {
      settle(makeSummary())
    })
    expect(await screen.findByTestId('stat-total')).toBeInTheDocument()
    expect(screen.queryByTestId('stats-skeleton')).toBeNull()
    expect(within(screen.getByTestId('stat-total')).getByText('42')).toBeInTheDocument()
  })

  it('统计加载失败：错误行 + 重试按钮，重试成功后显示真实统计并清除错误', async () => {
    const aurora = stubAurora({})
    aurora.activity.summary.mockRejectedValueOnce(new Error('boom'))
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    )

    const errorRow = await screen.findByTestId('dashboard-stats-error')
    expect(errorRow).toHaveTextContent('统计数据加载失败：boom')
    const retry = screen.getByTestId('dashboard-stats-retry')
    expect(retry).toHaveTextContent('重试')

    fireEvent.click(retry)
    const total = await screen.findByTestId('stat-total')
    expect(await within(total).findByText('42')).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-stats-error')).toBeNull()
  })

  it('统计卡 / 日历 / 星罐读真实 summary；最近活动取最新 3 条', async () => {
    stubAurora({
      records: [
        record({ id: 'r1', title: 'Older take', createdAt: '2026-12-16T08:00:00', engine: 'text' }),
        record({ id: 'r2', title: 'Newest take', createdAt: '2026-12-18T10:30:00', engine: 'whisper-small' }),
        record({ id: 'r3', title: 'Middle take', createdAt: '2026-12-17T09:00:00', engine: 'whisper-base' }),
        record({ id: 'r4', title: 'Dropped take', createdAt: '2026-12-15T07:00:00', engine: 'ocr' })
      ]
    })
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    )

    // 三项统计 = 识别总数 / 连续天数 / 积分（先等骨架退场）
    const totalCard = await screen.findByTestId('stat-total')
    expect(within(totalCard).getByText('42')).toBeInTheDocument()
    expect(within(screen.getByTestId('stat-streak')).getByText('3')).toBeInTheDocument()
    expect(within(screen.getByTestId('stat-points')).getByText('45')).toBeInTheDocument()

    // 日历计数 = 识别 + 练习（今日 2+1=3）
    expect(await screen.findByTitle(`${todayKey()} · 3`)).toBeInTheDocument()

    // 星罐用真实积分（2D 占位阶段也读真值）
    expect(screen.getByTestId('star-jar')).toHaveAttribute('data-points', '45')

    // 最近活动：最新 3 条，倒序，含标题/时间/引擎
    const rows = await screen.findAllByTestId('recent-row')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('Newest take')
    expect(rows[0]).toHaveTextContent('2026-12-18 10:30')
    expect(rows[0]).toHaveTextContent('whisper-small')
    expect(rows[1]).toHaveTextContent('Middle take')
    expect(rows[2]).toHaveTextContent('Older take')
    expect(screen.queryByText('Dropped take')).toBeNull()
  })
})
