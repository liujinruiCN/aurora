// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { KaraokeText } from '../src/renderer/src/components/teleprompter/karaoke-text'
import type { TranscriptDoc } from '../src/shared/transcript'

beforeAll(() => { initI18n('zh-CN') })
const doc: TranscriptDoc = {
  version: 1,
  segments: [{ text: 'ab cd', start: 0, end: 2, words: [ { text: 'ab', start: 0, end: 1 }, { text: 'cd', start: 1, end: 2 } ] }]
}

describe('KaraokeText', () => {
  it('按词渲染 span 且已完成/当前/未到状态可区分', () => {
    render(<KaraokeText doc={doc} offsetMs={0} getPosition={() => 1.2} fontSize={32} />)
    const spans = screen.getAllByTestId('karaoke-word')
    expect(spans).toHaveLength(2)
    expect(spans[0]!.className).toContain('text-secondary')
    expect(spans[1]!.className).toContain('karaoke-active')
  })

  it('日语假名之间不插入空格', () => {
    const jpDoc: TranscriptDoc = {
      version: 1,
      segments: [{ text: 'これはテスト', start: 0, end: 2, words: [ { text: 'これは', start: 0, end: 1 }, { text: 'テスト', start: 1, end: 2 } ] }]
    }
    const { container } = render(<KaraokeText doc={jpDoc} offsetMs={0} getPosition={() => 0} fontSize={32} />)
    expect(container.textContent).toBe('これはテスト')
  })
})
