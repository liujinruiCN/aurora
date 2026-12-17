import { existsSync } from 'node:fs'
import type { AppInfo } from '@shared/ipc'
import { IPC } from '@shared/ipc'
import type { MediaService } from './services/media'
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

function assertPath(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !existsSync(value)) throw new Error('invalid path')
}

export function bindMedia(ipc: IpcHandleLike, svc: MediaService): void {
  ipc.handle(IPC.mediaProbe, (_event, path) => {
    assertPath(path)
    return svc.probe(path)
  })
  ipc.handle(IPC.mediaPeaks, (_event, path, buckets) => {
    assertPath(path)
    return svc.peaks(path, typeof buckets === 'number' ? buckets : undefined)
  })
  ipc.handle(IPC.mediaDecodePcm, (_event, path, targetSampleRate) => {
    assertPath(path)
    if (typeof targetSampleRate !== 'number' || !Number.isFinite(targetSampleRate)) {
      throw new Error('invalid sample rate')
    }
    return svc.decodePcm(path, targetSampleRate)
  })
}
