import type { AppInfo } from '@shared/ipc'
import { IPC } from '@shared/ipc'
import type { SettingsService } from './services/settings'

export type IpcHandleLike = {
  handle(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown): void
}

export function bindSettings(ipc: IpcHandleLike, svc: SettingsService): void {
  ipc.handle(IPC.settingsGet, () => svc.get())
  ipc.handle(IPC.settingsPatch, (_event, partial) => svc.patch(partial as never))
}

export function bindApp(ipc: IpcHandleLike, info: AppInfo): void {
  ipc.handle(IPC.appInfo, () => info)
}
