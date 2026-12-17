// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { ScrollMode } from '../src/renderer/src/components/teleprompter/scroll-mode'
import type { TranscriptDoc } from '../src/shared/transcript'

beforeAll(() => { initI18n('zh-CN') })

const doc: TranscriptDoc = {
  version: 1,
  segments: [
    { text: 'aa bb', start: 0, end: 2, words: [ { text: 'aa', start: 0, end: 1 }, { text: 'bb', start: 1, end: 2 } ] },
    { text: 'cc', start: 2, end: 3, words: [ { text: 'cc', start: 2, end: 3 } ] }
  ]
}

describe('ScrollMode', () => {
  it('渲染全部词并暴露容器 testid', () => {
    render(<ScrollMode doc={doc} offsetMs={0} getPosition={() => 0.2} fontSize={24} playing={false} scrollSpeed={1} />)
    expect(screen.getAllByTestId('karaoke-word')).toHaveLength(3)
    expect(screen.getByTestId('scroll-container')).toBeInTheDocument()
  })
  it('滚轮输入触发手动接管标记', () => {
    const onManual = vi.fn()
    render(<ScrollMode doc={doc} offsetMs={0} getPosition={() => 0.2} fontSize={24} playing={false} scrollSpeed={1} onManualScroll={onManual} />)
    screen.getByTestId('scroll-container').dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }))
    expect(onManual).toHaveBeenCalled()
  })
})
