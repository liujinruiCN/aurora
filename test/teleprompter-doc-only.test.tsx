// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import type { TranscriptDoc } from '../src/shared/transcript'
import { usePlayerStore } from '../src/renderer/src/state/player'
import TeleprompterPage from '../src/renderer/src/modules/teleprompter/page'

const doc: TranscriptDoc = {
  version: 1,
  segments: [
    {
      text: 'aa bb',
      start: 0,
      end: 2,
      words: [
        { text: 'aa', start: 0, end: 1 },
        { text: 'bb', start: 1, end: 2 }
      ]
    }
  ]
}

beforeAll(() => {
  initI18n('zh-CN')
})

beforeEach(() => {
  ;(window as unknown as { aurora: unknown }).aurora = {
    app: { onOpenFile: vi.fn(() => () => undefined) },
    dialog: { open: vi.fn(async () => []), save: vi.fn(async () => null) },
    practice: { report: vi.fn(async () => ({ completed: false })) }
  }
  usePlayerStore.setState({ doc: null, media: null, info: null, clock: null, error: null })
})

describe('TeleprompterPage 仅文稿态', () => {
  it('无媒体但已有文稿：渲染舞台与显示控制（可滚动/行模式练习），不显示空态拖放区', () => {
    act(() => {
      usePlayerStore.setState({ doc })
    })
    render(<TeleprompterPage />)
    expect(screen.getByTestId('tp-doconly')).toBeInTheDocument()
    expect(screen.getByTestId('tp-stage')).toBeInTheDocument()
    expect(screen.getByTestId('display-bar')).toBeInTheDocument()
    expect(screen.getByTestId('mode-scroll')).toBeInTheDocument()
    expect(screen.queryByTestId('tp-dropzone')).not.toBeInTheDocument()
  })

  it('既无媒体也无文稿：保持空态拖放区', () => {
    render(<TeleprompterPage />)
    expect(screen.getByTestId('tp-dropzone')).toBeInTheDocument()
    expect(screen.queryByTestId('tp-doconly')).not.toBeInTheDocument()
  })
})
