// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Button } from '../src/renderer/src/components/ui/button'
import { Badge } from '../src/renderer/src/components/ui/badge'

describe('UI primitives', () => {
  it('Button 渲染并可点击', async () => {
    const onClick = vi.fn()
    render(<Button onClick={onClick}>开始</Button>)
    await userEvent.click(screen.getByRole('button', { name: '开始' }))
    expect(onClick).toHaveBeenCalledTimes(1)
  })
  it('Button primary 变体带渐变令牌类', () => {
    render(<Button variant="primary">P</Button>)
    expect(screen.getByRole('button').className).toContain('bg-[image:var(--accent-gradient)]')
  })
  it('Badge 渲染文本', () => {
    render(<Badge tone="positive">+1</Badge>)
    expect(screen.getByText('+1')).toBeInTheDocument()
  })
})
