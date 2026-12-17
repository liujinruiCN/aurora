// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { initI18n } from '../src/renderer/src/lib/i18n'
import DashboardPage from '../src/renderer/src/modules/dashboard/page'

beforeAll(() => { initI18n('zh-CN') })

describe('DashboardPage', () => {
  it('渲染问候、三项统计与四个模块卡', () => {
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    )
    expect(screen.getByTestId('dash-greeting')).toBeInTheDocument()
    expect(screen.getByTestId('stat-total')).toBeInTheDocument()
    expect(screen.getByTestId('stat-streak')).toBeInTheDocument()
    expect(screen.getByTestId('stat-points')).toBeInTheDocument()
    expect(screen.getAllByTestId(/module-card-/)).toHaveLength(4)
    expect(screen.getByText('还没有练习记录，去识别一段音频开始吧。')).toBeInTheDocument()
  })
})
