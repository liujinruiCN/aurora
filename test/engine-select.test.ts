import { describe, expect, it } from 'vitest'
import { recommendEngine } from '../src/shared/engine-select'

const yes = () => 'probably'
const no = () => ''

describe('recommendEngine', () => {
  it('allowlist 内且 canPlayType 支持 → media', () => {
    expect(recommendEngine('mp3', 'mp3', yes)).toBe('media')
    expect(recommendEngine('flac', 'flac', yes)).toBe('media')
  })
  it('异域容器 → pcm', () => {
    expect(recommendEngine('ape', null, yes)).toBe('pcm')
    expect(recommendEngine('dsf', null, yes)).toBe('pcm')
    expect(recommendEngine('wma', null, yes)).toBe('pcm')
  })
  it('allowlist 内但 canPlayType 拒绝 → pcm', () => {
    expect(recommendEngine('m4a', 'alac', no)).toBe('pcm')
  })
  it('未知编码 → 保守走 pcm', () => {
    expect(recommendEngine('mp4', 'h265', yes)).toBe('pcm')
  })
})
