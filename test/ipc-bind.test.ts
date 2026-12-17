import { describe, expect, it } from 'vitest'
import { bindSettings } from '../src/main/ipc'
import { createSettingsService } from '../src/main/services/settings'
import { IPC } from '../src/shared/ipc'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fakeIpc() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    handle(channel: string, fn: (...args: unknown[]) => unknown) {
      handlers.set(channel, fn)
    },
    invoke(channel: string, ...args: unknown[]) {
      const h = handlers.get(channel)
      if (!h) throw new Error(`no handler for ${channel}`)
      return h({}, ...args)
    }
  }
}

describe('bindSettings', () => {
  it('注册 get/patch 并经 ipc 往返', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-'))
    try {
      const ipc = fakeIpc()
      bindSettings(ipc, createSettingsService(dir))
      const init = (await ipc.invoke(IPC.settingsGet)) as { theme: string }
      expect(init.theme).toBe('dark')
      const patched = (await ipc.invoke(IPC.settingsPatch, { theme: 'light' })) as { theme: string }
      expect(patched.theme).toBe('light')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
