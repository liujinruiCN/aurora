import { existsSync } from 'node:fs'
import type { OpenDialogOptions, OpenDialogReturnValue } from 'electron'
import type { AppInfo } from '@shared/ipc'
import { IPC } from '@shared/ipc'
import type { MediaService } from './services/media'
import type { SettingsService } from './services/settings'

export type IpcHandleLike = {
  handle(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown): void
}

/** electron dialog 的最小结构（便于注入桩） */
export interface DialogLike {
  showOpenDialog(options: OpenDialogOptions): Promise<OpenDialogReturnValue>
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

/** 读取文本文件的注入点（默认 node:fs/promises readFile；测试可替换） */
export type ReadTextFile = (path: string, encoding: 'utf8') => Promise<string>

/** transcript:read —— 读取转写文件全文；路径校验与媒体 IPC 一致（string + existsSync） */
export function bindFiles(ipc: IpcHandleLike, readText: ReadTextFile): void {
  ipc.handle(IPC.transcriptRead, (_event, path) => {
    assertPath(path)
    return readText(path, 'utf8')
  })
}

const MEDIA_FILTERS = [
  { name: 'Audio', extensions: ['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac'] },
  { name: 'Video', extensions: ['mp4', 'webm', 'mov'] },
  { name: 'All Files', extensions: ['*'] }
]

const TRANSCRIPT_FILTERS = [{ name: 'Subtitles', extensions: ['srt', 'vtt', 'json'] }]

function filtersFor(kind: unknown): OpenDialogOptions['filters'] | null {
  if (kind === 'media') return MEDIA_FILTERS
  if (kind === 'transcript') return TRANSCRIPT_FILTERS
  return null
}

/** dialog:open —— 原生文件选择框；取消时返回空数组 */
export function bindDialog(ipc: IpcHandleLike, dialog: DialogLike): void {
  ipc.handle(IPC.dialogOpen, async (_event, kind) => {
    const filters = filtersFor(kind)
    if (!filters) throw new Error('invalid dialog kind')
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters
    })
    return result.canceled ? [] : result.filePaths
  })
}
