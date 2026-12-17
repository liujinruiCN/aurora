import { describe, expect, it } from 'vitest'
import { fromMediaUrl, toMediaUrl } from '../src/shared/media-url'

describe('aurora-media URL', () => {
  it('Windows 反斜杠路径往返一致', () => {
    const path = 'C:\\Users\\aurora\\录音\\take-01.wav'
    const url = toMediaUrl(path)
    expect(url.startsWith('aurora-media://file/')).toBe(true)
    expect(fromMediaUrl(url)).toBe(path)
  })

  it('含空格的路径往返一致', () => {
    const path = 'D:/Voice Notes/第 1 期 final.wav'
    const url = toMediaUrl(path)
    expect(url).toContain('%20')
    expect(url).not.toContain(' ')
    expect(fromMediaUrl(url)).toBe(path)
  })
})
