import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DownloadSimple, UploadSimple } from '@phosphor-icons/react'
import type { TranscriptDoc } from '@shared/transcript'
import { toJson, toSrt, toVtt } from '@shared/transcript/writer'
import { usePlayerStore } from '../../state/player'
import { Button } from '../ui/button'

export type ExportFormat = 'srt' | 'vtt' | 'json'

const FORMATS: ExportFormat[] = ['srt', 'vtt', 'json']
const TOAST_MS = 3000

const FORMAT_LABEL_KEY: Record<ExportFormat, string> = {
  srt: 'teleprompter.exportSrt',
  vtt: 'teleprompter.exportVtt',
  json: 'teleprompter.exportJson'
}

function baseName(path: string): string {
  const segments = path.split(/[\\/]/)
  return segments[segments.length - 1] ?? path
}

/** 去掉扩展名的文件名；无扩展名时原样返回。 */
function stem(path: string): string {
  const name = baseName(path)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/** 按选择的格式写出当前文档（writer 纯函数，导出内容不含词级时间）。 */
export function buildExportContent(doc: TranscriptDoc, format: ExportFormat): string {
  if (format === 'vtt') return toVtt(doc)
  if (format === 'json') return toJson(doc)
  return toSrt(doc)
}

/**
 * 导入 / 导出面板（Plan 2 §5.4）：
 * - 导入：dialog.open('transcript') → store.openTranscript（解析 + 伪词收口在 store 内）
 * - 导出：SRT / VTT / JSON → dialog.save（主进程写文件）→ 成功后就地内联 toast 3s
 * toast 为组件本地状态，不落 store。
 */
export function ImportExport(): React.JSX.Element {
  const { t } = useTranslation()
  const doc = usePlayerStore((state) => state.doc)
  const mediaPath = usePlayerStore((state) => state.media?.path ?? null)
  const [format, setFormat] = useState<ExportFormat>('srt')
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (toastTimer.current !== null) clearTimeout(toastTimer.current)
    },
    []
  )

  const showToast = (text: string): void => {
    setToast(text)
    if (toastTimer.current !== null) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => {
      toastTimer.current = null
      setToast(null)
    }, TOAST_MS)
  }

  const handleImport = async (): Promise<void> => {
    let paths: string[]
    try {
      paths = await window.aurora.dialog.open('transcript')
    } catch (err) {
      console.error('import failed', err)
      return
    }
    const first = paths[0]
    if (!first) return
    // 失败时不 toast：页面 error bar 已展示具体原因（store.openTranscript 写入 error）
    const ok = await usePlayerStore.getState().openTranscript(first)
    if (ok === true) showToast(t('teleprompter.imported'))
  }

  const handleExport = async (): Promise<void> => {
    const current = usePlayerStore.getState().doc
    if (!current) return
    const content = buildExportContent(current, format)
    const defaultName = `${mediaPath ? stem(mediaPath) : 'transcript'}.${format}`
    try {
      const saved = await window.aurora.dialog.save({ defaultName, content })
      // null = 用户取消，保持静默；成功才提示已导出
      if (saved) showToast(t('teleprompter.exportSaved'))
    } catch (err) {
      // F4：写盘/对话框失败不再静默——复用同一 toast 区域提示失败
      console.error('export failed', err)
      showToast(t('teleprompter.exportFailed'))
    }
  }

  const selectClass =
    'h-8 rounded-[10px] border border-line bg-surface-2 px-2 text-xs text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

  return (
    <div data-testid="import-export" className="mt-3 flex flex-wrap items-center gap-2">
      <Button data-testid="ie-import" variant="subtle" size="sm" onClick={() => void handleImport()}>
        <UploadSimple size={14} />
        {t('teleprompter.importTranscript')}
      </Button>
      {toast !== null && (
        <span data-testid="ie-toast" className="text-xs text-accent">
          {toast}
        </span>
      )}
      <div className="ml-auto flex items-center gap-2">
        <select
          data-testid="export-format"
          aria-label={t('teleprompter.exportLabel')}
          title={t('teleprompter.exportLabel')}
          value={format}
          onChange={(e) => {
            const next = e.target.value
            if ((FORMATS as string[]).includes(next)) setFormat(next as ExportFormat)
          }}
          className={selectClass}
        >
          {FORMATS.map((f) => (
            <option key={f} value={f}>
              {t(FORMAT_LABEL_KEY[f])}
            </option>
          ))}
        </select>
        <Button
          data-testid="export-btn"
          variant="subtle"
          size="sm"
          disabled={!doc}
          onClick={() => void handleExport()}
        >
          <DownloadSimple size={14} />
          {t('teleprompter.exportLabel')}
        </Button>
      </div>
    </div>
  )
}
