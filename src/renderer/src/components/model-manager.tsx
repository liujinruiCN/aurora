import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  formatBytes,
  modelMetaOf,
  type ModelId,
  type ModelProgressEvent,
  type ModelStatus
} from '@shared/models'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { useToastStore } from '../state/toast'

const NAME_KEYS: Record<ModelId, string> = {
  'whisper-base': 'settings.modelWhisperBase',
  'tts-melo': 'settings.modelTtsMelo',
  sensevoice: 'settings.modelSensevoice',
  'paraformer-zh': 'settings.modelParaformerZh',
  'diarize-seg': 'settings.modelDiarizeSeg',
  'speaker-embed': 'settings.modelSpeakerEmbed'
}

const KIND_KEYS: Record<ModelStatus['kind'], string> = {
  whisper: 'settings.kindWhisper',
  tts: 'settings.kindTts',
  asr: 'settings.kindAsr',
  diarize: 'settings.kindDiarize'
}

interface DownloadState {
  received: number
  total: number | null
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * 设置页「模型管理」卡（Plan 4 T7）：
 * - 行数据来自 `models:list`，名称/类型/期望大小取共享 catalog meta；
 * - 下载为 fire-and-forget 启动，进度条由 `models:progress` 广播驱动
 *   （结束时 `done:true` → 清进度、刷新列表、toast；失败附 error）；
 * - 导入走主进程文件对话框；删除行内二次确认（不弹系统框）。
 * 事件订阅只在挂载时建立一次，卸载退订。
 */
export function ModelManager(): React.JSX.Element {
  const { t } = useTranslation()
  const [items, setItems] = useState<ModelStatus[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [downloads, setDownloads] = useState<Partial<Record<ModelId, DownloadState>>>({})
  const [confirming, setConfirming] = useState<ModelId | null>(null)
  const [busy, setBusy] = useState<ModelId | null>(null)

  const toast = (message: string): void => {
    useToastStore.getState().show(message)
  }

  const refresh = useCallback(async (): Promise<void> => {
    const list = await window.aurora.models.list()
    setItems(list)
    setLoadError(null)
  }, [])

  useEffect(() => {
    let alive = true
    refresh().catch((err: unknown) => {
      if (alive) setLoadError(errorMessage(err))
    })
    return () => {
      alive = false
    }
  }, [refresh])

  useEffect(() => {
    const off = window.aurora.models.onProgress((event: ModelProgressEvent) => {
      if (event.done !== true) {
        setDownloads((prev) => ({
          ...prev,
          [event.id]: { received: event.received, total: event.total }
        }))
        return
      }
      setDownloads((prev) => {
        const next = { ...prev }
        delete next[event.id]
        return next
      })
      if (event.error !== undefined) {
        toast(t('settings.downloadFailed', { error: event.error }))
      } else {
        toast(t('settings.downloadDone', { name: t(NAME_KEYS[event.id]) }))
      }
      refresh().catch(() => {
        // 刷新失败保留当前列表；下次操作会再尝试
      })
    })
    return off
  }, [refresh, t])

  const startDownload = (id: ModelId): void => {
    if (downloads[id] !== undefined) return
    const meta = modelMetaOf(id)
    setDownloads((prev) => ({ ...prev, [id]: { received: 0, total: meta?.bytes ?? null } }))
    window.aurora.models.download(id).catch((err: unknown) => {
      setDownloads((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      toast(t('settings.downloadFailed', { error: errorMessage(err) }))
    })
  }

  const importModel = async (id: ModelId): Promise<void> => {
    if (busy !== null) return
    setBusy(id)
    try {
      const filePath = await window.aurora.models.import(id)
      if (filePath === null) return
      toast(t('settings.importDone', { name: t(NAME_KEYS[id]) }))
      await refresh()
    } catch (err) {
      toast(t('settings.importFailed', { error: errorMessage(err) }))
    } finally {
      setBusy(null)
    }
  }

  const removeModel = async (id: ModelId): Promise<void> => {
    if (busy !== null) return
    setBusy(id)
    try {
      await window.aurora.models.remove(id)
      setConfirming(null)
      toast(t('settings.removeDone', { name: t(NAME_KEYS[id]) }))
      await refresh()
    } catch (err) {
      toast(t('settings.removeFailed', { error: errorMessage(err) }))
    } finally {
      setBusy(null)
    }
  }

  const percentOf = (state: DownloadState, fallback: number | null): number => {
    const total = state.total ?? fallback ?? 0
    if (!Number.isFinite(total) || total <= 0) return 0
    return Math.min(100, Math.round((state.received / total) * 100))
  }

  return (
    <Card data-testid="settings-models" className="p-4">
      <h3 className="text-sm font-semibold text-primary">{t('settings.models')}</h3>
      <p className="mt-1 text-[11px] text-faint">{t('settings.modelsHint')}</p>

      {loadError !== null && (
        <p
          data-testid="model-manager-error"
          role="alert"
          className="mt-2 rounded-[8px] border border-danger/30 bg-danger/10 px-2 py-1 text-[11px] text-danger"
        >
          {t('settings.modelsLoadFailed', { error: loadError })}
        </p>
      )}

      <ul className="mt-3 flex flex-col gap-2">
        {(items ?? []).map((item) => {
          const meta = modelMetaOf(item.id)
          const name = t(NAME_KEYS[item.id])
          const size = item.present ? item.sizeBytes : (meta?.bytes ?? null)
          const progress = downloads[item.id]
          const percent = progress === undefined ? 0 : percentOf(progress, meta?.bytes ?? null)
          return (
            <li
              key={item.id}
              data-testid={`model-row-${item.id}`}
              className="rounded-[10px] border border-line bg-surface-2 px-3 py-2"
            >
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      data-testid={`model-name-${item.id}`}
                      className="text-xs font-medium text-primary"
                    >
                      {name}
                    </span>
                    <Badge
                      data-testid={`model-status-${item.id}`}
                      tone={item.present ? 'positive' : 'neutral'}
                    >
                      {item.present ? t('settings.statusPresent') : t('settings.statusMissing')}
                    </Badge>
                    {meta?.optional === true && (
                      <Badge data-testid={`model-optional-${item.id}`} tone="neutral">
                        {t('settings.statusOptional')}
                      </Badge>
                    )}
                    <span className="text-[11px] text-faint">{item.fileName}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-secondary">
                    <span>{t(KIND_KEYS[item.kind])}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{size === null ? '—' : formatBytes(size)}</span>
                  </div>
                </div>

                <div className="ml-auto flex shrink-0 items-center gap-2">
                  {!item.present && (
                    <>
                      <Button
                        data-testid={`model-download-${item.id}`}
                        variant="primary"
                        size="sm"
                        disabled={progress !== undefined || busy !== null}
                        onClick={() => startDownload(item.id)}
                      >
                        {t('settings.download')}
                      </Button>
                      <Button
                        data-testid={`model-import-${item.id}`}
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => void importModel(item.id)}
                      >
                        {t('settings.import')}
                      </Button>
                    </>
                  )}
                  {item.present && confirming !== item.id && (
                    <Button
                      data-testid={`model-remove-${item.id}`}
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => setConfirming(item.id)}
                    >
                      {t('settings.remove')}
                    </Button>
                  )}
                  {item.present && confirming === item.id && (
                    <>
                      <Button
                        data-testid={`model-confirm-remove-${item.id}`}
                        variant="primary"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => void removeModel(item.id)}
                      >
                        {t('settings.confirmRemove')}
                      </Button>
                      <Button
                        data-testid={`model-cancel-remove-${item.id}`}
                        variant="ghost"
                        size="sm"
                        onClick={() => setConfirming(null)}
                      >
                        {t('settings.cancelRemove')}
                      </Button>
                    </>
                  )}
                </div>
              </div>

              {progress !== undefined && (
                <div data-testid={`model-progress-${item.id}`} className="mt-2">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-1">
                    <div
                      data-testid={`model-progress-bar-${item.id}`}
                      data-progress={percent}
                      className="h-full bg-accent transition-[width] duration-150"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <span className="mt-1 inline-block text-[10px] tabular-nums text-secondary">
                    {t('settings.downloading', { percent })}
                  </span>
                </div>
              )}
            </li>
          )
        })}
      </ul>

      <div
        data-testid="model-notes"
        className="mt-4 border-t border-line pt-3 text-[11px] leading-relaxed text-faint"
      >
        <p className="font-medium text-secondary">{t('settings.noteTitle')}</p>
        <p className="mt-1">{t('settings.noteTessdata')}</p>
        <p>{t('settings.noteTts')}</p>
      </div>
    </Card>
  )
}
