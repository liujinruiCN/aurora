// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { WordEditor } from '../src/renderer/src/components/teleprompter/stage'
import type { TranscriptDoc } from '../src/shared/transcript'

beforeAll(() => {
  initI18n('zh-CN')
})

const make = (): TranscriptDoc => ({
  version: 1,
  segments: [
    {
      text: 'ab cd ef',
      start: 0,
      end: 3,
      words: [
        { text: 'ab', start: 0, end: 1 },
        { text: 'cd', start: 1, end: 2 },
        { text: 'ef', start: 2, end: 3 }
      ]
    }
  ]
})

const appliedDoc = (onApply: ReturnType<typeof vi.fn>): TranscriptDoc =>
  onApply.mock.calls[0]![0] as TranscriptDoc

describe('WordEditor', () => {
  it('清空 end 输入后应用：end 回退原始值，不会被当成 0', async () => {
    const doc = make()
    const onApply = vi.fn()
    render(<WordEditor doc={doc} wordIndex={1} onApply={onApply} onClose={() => {}} />)

    await userEvent.clear(screen.getByTestId('word-end'))
    await userEvent.click(screen.getByTestId('word-apply'))

    expect(onApply).toHaveBeenCalledTimes(1)
    const word = appliedDoc(onApply).segments[0]!.words[1]!
    expect(word.end).toBe(2)
    expect(word.end).not.toBe(0)
    expect(word.start).toBe(1)
  })

  it('仅改文本时应用不重写时间（bit-exact 保持原始浮点）', async () => {
    const doc: TranscriptDoc = {
      version: 1,
      segments: [
        {
          text: 'hello world',
          start: 0.833333,
          end: 2.5,
          words: [
            { text: 'hello', start: 0.833333, end: 1.666667 },
            { text: 'world', start: 1.666667, end: 2.5 }
          ]
        }
      ]
    }
    const onApply = vi.fn()
    render(<WordEditor doc={doc} wordIndex={0} onApply={onApply} onClose={() => {}} />)

    await userEvent.clear(screen.getByTestId('word-text'))
    await userEvent.type(screen.getByTestId('word-text'), 'hey')
    await userEvent.click(screen.getByTestId('word-apply'))

    expect(onApply).toHaveBeenCalledTimes(1)
    const word = appliedDoc(onApply).segments[0]!.words[0]!
    expect(word.start).toBe(0.833333)
    expect(word.end).toBe(1.666667)
    expect(word.text).toBe('hey')
  })
})
