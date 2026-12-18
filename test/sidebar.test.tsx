// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { TooltipProvider } from '@radix-ui/react-tooltip'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { Sidebar } from '../src/renderer/src/layout/sidebar'

/** 侧栏品牌位（Plan 6 T1）：img 图标（alt = appName）取代原字母 A 瓷砖 */

beforeAll(() => {
  initI18n('en-US')
})

function renderSidebar(): void {
  render(
    <TooltipProvider>
      <MemoryRouter>
        <Sidebar />
      </MemoryRouter>
    </TooltipProvider>
  )
}

describe('Sidebar brand logo', () => {
  it('渲染 app-icon 图片（alt 取 appName），不再有字母 A 瓷砖', () => {
    renderSidebar()
    const logo = screen.getByTestId('brand-logo')
    expect(logo.tagName).toBe('IMG')
    expect(logo).toHaveAttribute('alt', 'Aurora')
    expect(logo.getAttribute('src')).toContain('app-icon')
    expect(screen.queryByText('A')).toBeNull()
  })

  it('导航项保持完整（品牌位替换不影响模块入口）', () => {
    renderSidebar()
    expect(screen.getByTestId('nav-dashboard')).toBeInTheDocument()
    expect(screen.getByTestId('nav-settings')).toBeInTheDocument()
  })
})
