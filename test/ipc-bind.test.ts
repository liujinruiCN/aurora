import { describe, expect, it, vi } from 'vitest'
import { bindLibraryUpdate, bindMedia, bindRecognition, bindSettings } from '../src/main/ipc'
import { createSettingsService } from '../src/main/services/settings'
import type { LibraryService } from '../src/main/services/library'
import type { RecognitionService } from '../src/main/services/recognition'
import { IPC } from '../src/shared/ipc'
import type { RecognitionOptions } from '../src/shared/recognition'
import type { MediaInfo, PcmResult, PeaksResult } from '../src/shared/media'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
      // 与 Electron ipcMain.handle 语义一致：handler 同步抛错 → invoke 返回 rejected promise
      return Promise.resolve().then(() => h({}, ...args))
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

describe('bindMedia', () => {
  function fakeService(info: MediaInfo, peaks: PeaksResult, pcm: PcmResult) {
    return {
      probe: vi.fn(async (_path: string) => info),
      peaks: vi.fn(async (_path: string, _buckets?: number) => peaks),
      decodePcm: vi.fn(async (_path: string, _rate: number) => pcm)
    }
  }

  it('路径非法时拒绝', async () => {
    const ipc = fakeIpc()
    const svc = fakeService({} as MediaInfo, { peaks: [], durationMs: 0 }, { sampleRate: 0, channels: 0, data: new ArrayBuffer(0) })
    bindMedia(ipc, svc)
    await expect(ipc.invoke(IPC.mediaProbe, 'C:/definitely/not/here.wav')).rejects.toThrow('invalid path')
    await expect(ipc.invoke(IPC.mediaPeaks, 123)).rejects.toThrow('invalid path')
    await expect(ipc.invoke(IPC.mediaDecodePcm, undefined, 48000)).rejects.toThrow('invalid path')
    expect(svc.probe).not.toHaveBeenCalled()
  })

  it('合法路径直通服务并带出结果', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-media-'))
    try {
      const file = join(dir, 'a.wav')
      await writeFile(file, '')
      const info: MediaInfo = {
        path: file,
        durationMs: 2000,
        hasAudio: true,
        hasVideo: false,
        audioCodec: 'pcm_s16le',
        container: 'wav',
        sampleRate: 44100,
        bitDepth: 16,
        engineHint: 'media'
      }
      const peaks: PeaksResult = { peaks: [0.5], durationMs: 2000 }
      const pcm: PcmResult = { sampleRate: 48000, channels: 2, data: new ArrayBuffer(16) }
      const ipc = fakeIpc()
      const svc = fakeService(info, peaks, pcm)
      bindMedia(ipc, svc)

      await expect(ipc.invoke(IPC.mediaProbe, file)).resolves.toBe(info)
      await expect(ipc.invoke(IPC.mediaPeaks, file, 64)).resolves.toBe(peaks)
      const out = (await ipc.invoke(IPC.mediaDecodePcm, file, 48000)) as PcmResult
      expect(out.data).toBeInstanceOf(ArrayBuffer)
      expect(out.data.byteLength).toBe(16)
      expect(svc.probe).toHaveBeenCalledWith(file)
      expect(svc.peaks).toHaveBeenCalledWith(file, 64)
      expect(svc.decodePcm).toHaveBeenCalledWith(file, 48000)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('decodePcm 目标采样率非数字时拒绝', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-media-'))
    try {
      const file = join(dir, 'a.wav')
      await writeFile(file, '')
      const ipc = fakeIpc()
      bindMedia(ipc, fakeService({} as MediaInfo, { peaks: [], durationMs: 0 }, { sampleRate: 0, channels: 0, data: new ArrayBuffer(0) }))
      await expect(ipc.invoke(IPC.mediaDecodePcm, file, 'fast')).rejects.toThrow('invalid sample rate')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('bindRecognition', () => {
  function options(): RecognitionOptions {
    return {
      engine: 'text',
      language: 'en',
      backend: 'auto',
      diarize: false,
      timestamps: true,
      markUncertain: true,
      punctuation: true,
      normalizeText: true,
      outputs: ['txt']
    }
  }

  function fakeService() {
    return {
      enqueue: vi.fn(async (_input: { path: string; options: RecognitionOptions }) => ({ jobId: 'job-1' })),
      cancel: vi.fn(),
      engines: vi.fn(() => [{ id: 'text', label: 'Text import', available: true }]),
      subscribe: vi.fn(() => () => undefined)
    }
  }

  it('start 校验路径与选项形状后透传', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-recognition-'))
    try {
      const file = join(dir, 'a.txt')
      await writeFile(file, 'hello\n', 'utf8')
      const ipc = fakeIpc()
      const svc = fakeService()
      const dialog = { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) }
      bindRecognition(ipc, { service: svc as unknown as RecognitionService, dialog })

      await expect(
        ipc.invoke(IPC.recognitionStart, { path: join(dir, 'missing.txt'), options: options() })
      ).rejects.toThrow('invalid path')
      await expect(ipc.invoke(IPC.recognitionStart, 42)).rejects.toThrow('invalid path')
      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: { engine: 'text' } })
      ).rejects.toThrow('invalid recognition options')
      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: { ...options(), backend: 'bogus' } })
      ).rejects.toThrow('invalid recognition options')
      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: { ...options(), outputs: ['pdf'] } })
      ).rejects.toThrow('invalid recognition options')

      await expect(
        ipc.invoke(IPC.recognitionStart, { path: file, options: options() })
      ).resolves.toEqual({ jobId: 'job-1' })
      expect(svc.enqueue).toHaveBeenCalledWith({ path: file, options: options() })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('cancel 校验 jobId；engines 直通；pickOutputDir 走目录对话框', async () => {
    const ipc = fakeIpc()
    const svc = fakeService()
    const dialog = { showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ['D:/exports'] })) }
    bindRecognition(ipc, { service: svc as unknown as RecognitionService, dialog })

    await expect(ipc.invoke(IPC.recognitionCancel, 42)).rejects.toThrow('invalid job id')
    await ipc.invoke(IPC.recognitionCancel, 'job-9')
    expect(svc.cancel).toHaveBeenCalledWith('job-9')

    expect(await ipc.invoke(IPC.recognitionEngines)).toEqual([
      { id: 'text', label: 'Text import', available: true }
    ])

    expect(await ipc.invoke(IPC.recognitionPickOutputDir)).toBe('D:/exports')
    expect(dialog.showOpenDialog).toHaveBeenCalledWith({
      properties: ['openDirectory', 'createDirectory']
    })
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    expect(await ipc.invoke(IPC.recognitionPickOutputDir)).toBeNull()
  })
})

describe('bindLibraryUpdate', () => {
  it('updateTranscript 严格校验 recordId 与 doc 后透传', async () => {
    const ipc = fakeIpc()
    const library = {
      updateTranscript: vi.fn(async (recordId: string, _doc: unknown) => ({ id: recordId }))
    }
    bindLibraryUpdate(ipc, library as unknown as LibraryService)
    const doc = { version: 1, segments: [{ text: 'a', start: 0, end: 1, words: [] }] }

    expect(await ipc.invoke(IPC.libraryUpdateTranscript, 'rec-1', doc)).toEqual({ id: 'rec-1' })
    expect(library.updateTranscript).toHaveBeenCalledWith('rec-1', doc)

    await expect(ipc.invoke(IPC.libraryUpdateTranscript, 1, doc)).rejects.toThrow('invalid record id')
    await expect(
      ipc.invoke(IPC.libraryUpdateTranscript, 'rec-1', { version: 2, segments: [] })
    ).rejects.toThrow('invalid transcript json')
    expect(library.updateTranscript).toHaveBeenCalledTimes(1)
  })
})
