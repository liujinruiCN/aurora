import { describe, expect, it } from 'vitest'
import { moduleRegistry, getNavModules } from '../src/renderer/src/modules/registry'

describe('module registry', () => {
  it('id 与 route 唯一', () => {
    const ids = moduleRegistry.map((m) => m.manifest.id)
    const routes = moduleRegistry.map((m) => m.manifest.route)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(routes).size).toBe(routes.length)
  })
  it('按 order 排序且包含基线 7 个模块', () => {
    const nav = getNavModules()
    // 不锁死总数：gen:module 新增模块后数量自然增加；基线模块必须都在
    const ids = nav.map((m) => m.id)
    for (const id of ['dashboard', 'teleprompter', 'recognize', 'records', 'calendar', 'toolbox', 'settings']) {
      expect(ids).toContain(id)
    }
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
