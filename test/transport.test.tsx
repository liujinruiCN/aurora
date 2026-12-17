// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { Transport } from '../src/renderer/src/components/player/transport'

beforeAll(() => { initI18n('zh-CN') })

describe('Transport', () => {
  it('点击播放按钮触发 onToggle；±5s 触发 onSeekBy', async () => {
    const onToggle = vi.fn()
    const onSeekBy = vi.fn()
    render(
      <Transport
        playing={false}
        duration={120}
        getPosition={() => 10}
        onToggle={onToggle}
        onSeekBy={onSeekBy}
        onRate={vi.fn()}
        rate={1}
        onVolume={vi.fn()}
        volume={0.8}
      />
    )
    await userEvent.click(screen.getByTestId('tp-toggle'))
    expect(onToggle).toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('tp-back5'))
    expect(onSeekBy).toHaveBeenCalledWith(-5)
    await userEvent.click(screen.getByTestId('tp-fwd5'))
    expect(onSeekBy).toHaveBeenCalledWith(5)
    expect(screen.getByTestId('tp-time').textContent).toContain('0:10')
  })
})
