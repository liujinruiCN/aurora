import { describe, expect, it } from 'vitest'
import { moduleRegistry, getNavModules } from '../src/renderer/src/modules/registry'

describe('module registry', () => {
  it('id 与 route 唯一', () => {
    const ids = moduleRegistry.map((m) => m.manifest.id)
    const routes = moduleRegistry.map((m) => m.manifest.route)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(routes).size).toBe(routes.length)
  })
  it('按 order 排序且包含 7 个模块', () => {
    const nav = getNavModules()
    expect(nav).toHaveLength(7)
    const orders = nav.map((m) => m.order)
    expect(orders).toEqual([...orders].sort((a, b) => a - b))
  })
  it('每个模块都有 titleKey 与 icon', () => {
    for (const m of moduleRegistry) {
      expect(m.manifest.titleKey).toMatch(/^nav\./)
      expect(m.manifest.icon).toBeTruthy()
    }
  })
})
