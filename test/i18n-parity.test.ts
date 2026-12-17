import { describe, expect, it } from 'vitest'
import zh from '../src/renderer/src/locales/zh-CN'
import en from '../src/renderer/src/locales/en-US'

function keys(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) => {
    const p = prefix ? `${prefix}.${k}` : k
    return typeof v === 'object' && v !== null ? keys(v as Record<string, unknown>, p) : [p]
  })
}

describe('locale parity', () => {
  it('zh-CN 与 en-US 键集合完全一致', () => {
    expect(keys(zh).sort()).toEqual(keys(en).sort())
  })
})
