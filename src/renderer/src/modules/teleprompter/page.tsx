import { useEffect, useState } from 'react'
import type { DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, MusicNotes, Subtitles, X } from '@phosphor-icons/react'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { Transport } from '../../components/player/transport'
import { Waveform } from '../../components/player/waveform'
import { cn } from '../../lib/cn'
import { DisplayBar } from '../../components/teleprompter/display-bar'
import { CalibrationBar } from '../../components/teleprompter/calibration-bar'
import { ImportExport } from '../../components/teleprompter/import-export'
import { TeleprompterStage } from '../../components/teleprompter/stage'
import { usePracticeTracker } from '../../lib/teleprompter/use-practice'
import { usePlayerStore } from '../../state/player'

function baseName(path: string): string {
  const segments = path.split(/[\\/]/)
  return segments[segments.length - 1] ?? path
}

/** 练习完成徽标的展示时长（毫秒）。 */
const PRACTICE_FLASH_MS = 3000

/** 提词器页面壳：空态 = 拖放/打开媒体；已加载态 = 文件名 + 波形 + 传输控件 + 显示控制 + 导入导出 + 舞台 */
export default function TeleprompterPage(): React.JSX.Element {
  const { t } = useTranslation()
  const player = usePlayerStore()
  const {
    media,
    info,
    peaks,
    clock,
    playing,
    rate,
    volume,
    loading,
    error,
    engineNote,
    focusMode,
    practiceFlash
  } = player
  const [dragOver, setDragOver] = useState(false)

  // 练习追踪：播放累计 → 暂停/换歌/卸载时上报；完成时置 practiceFlash
  usePracticeTracker()

  // 练习完成徽标：展示 3s 后自清（定时器卸载时清理）
  useEffect(() => {
    if (!practiceFlash) return
    const timer = setTimeout(() => usePlayerStore.getState().clearPracticeFlash(), PRACTICE_FLASH_MS)
    return () => clearTimeout(timer)
  }, [practiceFlash])

  // AURORA_OPEN_FILE / 系统「打开文件」广播：页面挂载时接入，空路径忽略
  useEffect(() => {
    const unsubscribe = window.aurora.app.onOpenFile((path) => {
      if (path) void usePlayerStore.getState().openFile(path)
    })
    return unsubscribe
  }, [])

  // 专注模式：Esc 退出（隐藏波形/传输/显示控制栏由渲染分支负责）
  useEffect(() => {
    if (!focusMode) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') usePlayerStore.getState().setFocusMode(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [focusMode])

  const duration = info ? info.durationMs / 1000 : 0

  const openDialog = async (kind: 'media' | 'transcript'): Promise<void> => {
    try {
      const paths = await window.aurora.dialog.open(kind)
      const first = paths[0]
      if (!first) return
      const store = usePlayerStore.getState()
      if (kind === 'media') await store.openFile(first)
      else await store.openTranscript(first)
    } catch (err) {
      console.error('dialog open failed', err)
    }
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files[0]
    if (!file) return
    // F1：Electron 32 起 File.path 被移除；经 preload 的 webUtils.getPathForFile 取磁盘路径
    let path = ''
    try {
      path = window.aurora.file.getPathForFile(file)
    } catch {
      path = ''
    }
    if (!path) {
      usePlayerStore.getState().setError(t('teleprompter.dropError'))
      return
    }
    void usePlayerStore.getState().openFile(path)
  }

  return (
    <div className="mx-auto flex h-full max-w-5xl flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 data-testid="tp-title" className="truncate text-sm font-semibold text-primary">
            {media ? baseName(media.path) : t('nav.teleprompter')}
          </h2>
          {engineNote && (
            <Badge tone="accent" data-testid="tp-engine-note">
              {t('teleprompter.enginePcm')}
            </Badge>
          )}
          {practiceFlash && (
            <Badge tone="accent" data-testid="practice-flash">
              {t('teleprompter.practiceDone')}
            </Badge>
          )}
          {loading && <span className="text-xs text-faint">···</span>}
        </div>
        <Button
          data-testid="tp-import"
          variant="subtle"
          size="sm"
          onClick={() => void openDialog('transcript')}
        >
          <Subtitles size={15} />
          {t('teleprompter.importTranscript')}
        </Button>
      </div>

      {error !== null && (
        <div
          data-testid="tp-error"
          className="flex items-center gap-2 rounded-[var(--radius-md)] border border-danger/30 bg-danger/10 py-1 pl-3 pr-1"
        >
          <span className="min-w-0 flex-1 truncate text-xs text-danger">{error}</span>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('teleprompter.errorDismiss')}
            title={t('teleprompter.errorDismiss')}
            onClick={() => usePlayerStore.getState().clearError()}
          >
            <X size={14} />
          </Button>
        </div>
      )}

      {media && info && clock ? (
        <div className="flex min-h-0 flex-1 flex-col gap-4">
          {!focusMode && (
            <Card className="p-4" data-testid="tp-player">
              <Waveform
                peaks={peaks}
                duration={duration}
                getPosition={() => clock.getPosition()}
                onSeek={(sec) => clock.seek(sec)}
              />
              <div className="mt-3">
                <Transport
                  playing={playing}
                  duration={duration}
                  getPosition={() => clock.getPosition()}
                  onToggle={() => void player.toggle()}
                  onSeekBy={player.seekBy}
                  onRate={player.setRate}
                  rate={rate}
                  onVolume={player.setVolume}
                  volume={volume}
                />
              </div>
              <DisplayBar />
              <ImportExport />
              <CalibrationBar offsetMs={player.offsetMs} onChange={player.setOffset} />
            </Card>
          )}
          <Card
            data-testid="tp-stage"
            className="flex min-h-[240px] flex-1 overflow-hidden"
          >
            <TeleprompterStage />
          </Card>
        </div>
      ) : player.doc !== null ? (
        // 仅文稿态（识别结果「仅打开提词器」/TTS 源等无媒体场景）：无波形与传输控件，
        // 保留显示控制（滚动/行模式）与导出，舞台按静态位置渲染。
        <div data-testid="tp-doconly" className="flex min-h-0 flex-1 flex-col gap-4">
          {!focusMode && (
            <Card className="p-4" data-testid="tp-doconly-controls">
              <DisplayBar />
              <ImportExport />
            </Card>
          )}
          <Card
            data-testid="tp-stage"
            className="flex min-h-[240px] flex-1 overflow-hidden"
          >
            <TeleprompterStage />
          </Card>
        </div>
      ) : (
        <Card
          data-testid="tp-dropzone"
          className={cn(
            'flex min-h-[320px] flex-1 flex-col items-center justify-center gap-3 border-2 border-dashed p-8 text-center transition-colors',
            dragOver ? 'border-accent bg-accent/10' : 'border-line'
          )}
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-1">
            <MusicNotes size={24} className="text-accent" />
          </div>
          <h3 className="text-base font-semibold text-primary">{t('teleprompter.emptyTitle')}</h3>
          <p className="max-w-sm text-sm text-secondary">{t('teleprompter.dropHint')}</p>
          <Button
            data-testid="tp-open-media"
            variant="primary"
            size="md"
            disabled={loading}
            onClick={() => void openDialog('media')}
          >
            <FolderOpen size={16} />
            {t('teleprompter.openMedia')}
          </Button>
          <p className="text-[11px] text-faint">{t('teleprompter.supportedFormats')}</p>
        </Card>
      )}
    </div>
  )
}
