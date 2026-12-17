import { describe, expect, it, vi } from 'vitest'
import type { SourceType } from '../src/shared/library'
import type { TranscriptDoc } from '../src/shared/transcript'
import {
  handoffToTeleprompter,
  needsMediaFor,
  type HandoffPlayer
} from '../src/renderer/src/lib/handoff'

const doc: TranscriptDoc = {
  version: 1,
  segments: [{ text: 'hello', start: 0, end: 1, words: [] }]
}

/** 记录调用顺序的播放器桩（openFile 成败/抛错可注入） */
function fakePlayer(
  over: { openFileOk?: boolean; openFileThrows?: boolean; openTranscriptOk?: boolean } = {}
) {
  const calls: string[] = []
  const player: HandoffPlayer = {
    openFile: vi.fn(async (path: string): Promise<boolean> => {
      calls.push(`openFile:${path}`)
      if (over.openFileThrows) throw new Error('probe failed')
      return over.openFileOk ?? true
    }),
    openTranscript: vi.fn(async (): Promise<boolean> => {
      calls.push('openTranscript')
      return over.openTranscriptOk ?? true
    }),
    clearMedia: vi.fn((): void => {
      calls.push('clearMedia')
    })
  }
  return { player, calls }
}

describe('needsMediaFor', () => {
  it('audio/video/tts 需要媒体；image/text 不需要', () => {
    expect(needsMediaFor('audio')).toBe(true)
    expect(needsMediaFor('video')).toBe(true)
    expect(needsMediaFor('tts')).toBe(true)
    expect(needsMediaFor('image')).toBe(false)
    expect(needsMediaFor('text')).toBe(false)
  })
})

describe('handoffToTeleprompter', () => {
  it('媒体源（audio/video/tts）：先 openFile(sourcePath) 再 openTranscript(doc)，不清媒体', async () => {
    for (const sourceType of ['audio', 'video', 'tts'] as SourceType[]) {
      const { player, calls } = fakePlayer()
      const outcome = await handoffToTeleprompter(
        { sourceType, sourcePath: 'D:/media/a.wav' },
        doc,
        player
      )
      expect(outcome).toEqual({ opened: true, mediaLoaded: true })
      expect(calls).toEqual(['openFile:D:/media/a.wav', 'openTranscript'])
    }
  })

  it('媒体装载失败（断链）：先回调 onMediaUnavailable，再继续 openTranscript 仅文稿', async () => {
    const { player, calls } = fakePlayer({ openFileOk: false })
    const onMediaUnavailable = vi.fn((): void => {
      calls.push('unavailable')
    })
    const outcome = await handoffToTeleprompter(
      { sourceType: 'audio', sourcePath: 'D:/gone.wav' },
      doc,
      player,
      { onMediaUnavailable }
    )
    expect(outcome).toEqual({ opened: true, mediaLoaded: false })
    expect(calls).toEqual(['openFile:D:/gone.wav', 'unavailable', 'openTranscript'])
  })

  it('openFile 抛错：按媒体不可用处理，不中断文稿交接', async () => {
    const { player, calls } = fakePlayer({ openFileThrows: true })
    const onMediaUnavailable = vi.fn()
    const outcome = await handoffToTeleprompter(
      { sourceType: 'video', sourcePath: 'D:/gone.mp4' },
      doc,
      player,
      { onMediaUnavailable }
    )
    expect(outcome).toEqual({ opened: true, mediaLoaded: false })
    expect(onMediaUnavailable).toHaveBeenCalledTimes(1)
    expect(calls).toEqual(['openFile:D:/gone.mp4', 'openTranscript'])
  })

  it('text/image 源：clearMedia → openTranscript，不触碰 openFile', async () => {
    for (const sourceType of ['text', 'image'] as SourceType[]) {
      const { player, calls } = fakePlayer()
      const outcome = await handoffToTeleprompter(
        { sourceType, sourcePath: 'D:/text/solo.txt' },
        doc,
        player
      )
      expect(outcome).toEqual({ opened: true, mediaLoaded: false })
      expect(calls).toEqual(['clearMedia', 'openTranscript'])
    }
  })

  it("media:'never'：媒体源也走 clearMedia 仅文稿分支", async () => {
    const { player, calls } = fakePlayer()
    const outcome = await handoffToTeleprompter(
      { sourceType: 'audio', sourcePath: 'D:/media/a.wav' },
      doc,
      player,
      { media: 'never' }
    )
    expect(outcome).toEqual({ opened: true, mediaLoaded: false })
    expect(calls).toEqual(['clearMedia', 'openTranscript'])
  })

  it('openTranscript 失败：opened=false（调用方不跳转）', async () => {
    const { player } = fakePlayer({ openFileOk: true, openTranscriptOk: false })
    const outcome = await handoffToTeleprompter(
      { sourceType: 'audio', sourcePath: 'D:/media/a.wav' },
      doc,
      player
    )
    expect(outcome).toEqual({ opened: false, mediaLoaded: true })
  })
})
