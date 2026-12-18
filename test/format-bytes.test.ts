import { describe, expect, it } from 'vitest'
import { formatBytes } from '../src/renderer/src/lib/format-bytes'

const MB = 1024 ** 2
const GB = 1024 ** 3

describe('formatBytes（设置页缓存行体积，MB/GB 一位小数）', () => {
  it('不足 1GB 一律 MB 一位小数', () => {
    expect(formatBytes(0)).toBe('0.0 MB')
    expect(formatBytes(1024)).toBe('0.0 MB')
    expect(formatBytes(1.5 * MB)).toBe('1.5 MB')
    expect(formatBytes(256 * MB)).toBe('256.0 MB')
    expect(formatBytes(GB - 1)).toBe('1024.0 MB')
  })

  it('≥1GB 用 GB 一位小数', () => {
    expect(formatBytes(GB)).toBe('1.0 GB')
    expect(formatBytes(1.5 * GB)).toBe('1.5 GB')
    expect(formatBytes(20 * GB)).toBe('20.0 GB')
  })

  it('非法值（负数/NaN/Infinity）返回占位符', () => {
    expect(formatBytes(-1)).toBe('—')
    expect(formatBytes(Number.NaN)).toBe('—')
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('—')
  })
})
