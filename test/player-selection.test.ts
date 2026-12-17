// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type { TranscriptDoc } from '../src/shared/transcript'
import { usePlayerStore } from '../src/renderer/src/state/player'

const doc = (label: string): TranscriptDoc => ({
  version: 1,
  segments: [
    {
      text: label,
      start: 0,
      end: 1,
      words: [{ text: label, start: 0, end: 1 }]
    }
  ]
})

describe('选词状态', () => {
  beforeEach(() => {
    usePlayerStore.getState().selectWord(null)
  })

  it('selectWord 写入与清空选中词', () => {
    usePlayerStore.getState().selectWord(3)
    expect(usePlayerStore.getState().selectedWordIndex).toBe(3)
    usePlayerStore.getState().selectWord(null)
    expect(usePlayerStore.getState().selectedWordIndex).toBeNull()
  })

  it('attachTranscriptDoc 换文档并清空选中', () => {
    const next = doc('v2')
    usePlayerStore.getState().selectWord(1)
    usePlayerStore.getState().attachTranscriptDoc(next)
    expect(usePlayerStore.getState().doc).toBe(next)
    expect(usePlayerStore.getState().selectedWordIndex).toBeNull()
  })
})
