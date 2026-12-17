// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import type { DayActivity } from '../src/shared/activity'
import { HeatmapFull } from '../src/renderer/src/components/charts/heatmap-full'

/** 固定结束日（周四）：53 周前 = 2025-12-15（周一），列数/标签可预期 */
const END = new Date(2026, 11, 17)

function day(date: string, over: Partial<DayActivity> = {}): DayActivity {
  return { date, recognitions: 0, practices: 0, points: 0, ...over }
}

beforeAll(() => {
  initI18n('zh-CN')
})

describe('HeatmapFull', () => {
  it('渲染 53 周 × 7 = 371 个日格与月份标签行（12 个左右）', () => {
    render(<HeatmapFull days={{}} selected={null} onSelectDay={() => {}} end={END} />)
    expect(screen.getAllByTestId(/^heat-cell-/)).toHaveLength(371)
    const labels = screen.getAllByTestId('heat-month-label')
    expect(labels.length).toBeGreaterThanOrEqual(12)
    expect(labels.length).toBeLessThanOrEqual(14)
  })

  it('level 沿用 getLevel：识别+练习计数映射五档热色，hover title 带计数', () => {
    render(
      <HeatmapFull
        days={{
          '2026-12-17': day('2026-12-17', { recognitions: 3, practices: 1, points: 4 }),
          '2026-12-16': day('2026-12-16', { recognitions: 1, practices: 0, points: 1 }),
          '2026-12-15': day('2026-12-15', { recognitions: 0, practices: 0, points: 0 })
        }}
        selected={null}
        onSelectDay={() => {}}
        end={END}
      />
    )
    const level3 = screen.getByTestId('heat-cell-2026-12-17')
    expect(level3).toHaveClass('bg-[var(--heat-3)]')
    expect(level3).toHaveAttribute('title', '2026-12-17 · 4')
    expect(screen.getByTestId('heat-cell-2026-12-16')).toHaveClass('bg-[var(--heat-1)]')
    expect(screen.getByTestId('heat-cell-2026-12-15')).toHaveClass('bg-[var(--heat-0)]')
    // 无数据的日子默认 0 档
    expect(screen.getByTestId('heat-cell-2026-12-14')).toHaveClass('bg-[var(--heat-0)]')
  })

  it('点击日格回调 onSelectDay；选中日环形高亮', () => {
    const onSelectDay = vi.fn()
    render(
      <HeatmapFull days={{}} selected="2026-12-17" onSelectDay={onSelectDay} end={END} />
    )
    const selectedCell = screen.getByTestId('heat-cell-2026-12-17')
    expect(selectedCell).toHaveAttribute('aria-pressed', 'true')
    expect(selectedCell).toHaveClass('ring-2')
    expect(screen.getByTestId('heat-cell-2026-12-10')).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByTestId('heat-cell-2026-12-10'))
    expect(onSelectDay).toHaveBeenCalledTimes(1)
    expect(onSelectDay).toHaveBeenCalledWith('2026-12-10')
  })
})
