import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  MAX_TRIM_SEC,
  TOOLBOX_FORMATS,
  TOOLBOX_TASKS,
  type ToolboxFormat,
  type ToolboxOptions,
  type ToolboxTask
} from '@shared/toolbox'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { cn } from '../../lib/cn'
import { useToastStore } from '../../state/toast'

const TASK_META: Record<ToolboxTask, { title: string; hint: string }> = {
  convert: { title: 'toolbox.taskConvert', hint: 'toolbox.taskConvertHint' },
  extract: { title: 'toolbox.taskExtract', hint: 'toolbox.taskExtractHint' },
  trim: { title: 'toolbox.taskTrim', hint: 'toolbox.taskTrimHint' },
  loudnorm: { title: 'toolbox.taskLoudnorm', hint: 'toolbox.taskLoudnormHint' }
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * 媒体工具箱页（Plan 5 T1，替换占位）：
 * 选择音视频文件 → 四张操作卡（转换/提取/裁剪/响度）→ 参数表 →
 * `toolbox:run` 启动（立即返回 taskId，进度经 `toolbox:progress` 广播驱动进度条）→
 * 完成显示输出路径并可「打开目录」（shell.showItemInFolder）。
 * 完成/失败均有全局 AppToast；页面内保留错误行便于回看。
 */
export default function ToolboxPage(): React.JSX.Element {
  const { t } = useTranslation()
  const [file, setFile] = useState<string | null>(null)
  const [durationSec, setDurationSec] = useState<number | null>(null)
  const [task, setTask] = useState<ToolboxTask>('convert')
  const [format, setFormat] = useState<ToolboxFormat>('mp3')
  const [startSec, setStartSec] = useState('0')
  const [endSec, setEndSec] = useState('30')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState(0)
  const [outputPath, setOutputPath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 事件可能在 run invoke 返回前到达，用 ref 门控而非 taskId 状态（避免时序空窗）
  const runningRef = useRef(false)

  const toast = (message: string): void => {
    useToastStore.getState().show(message)
  }

  useEffect(() => {
    const off = window.aurora.toolbox.onProgress((event) => {
      if (!runningRef.current) return
      if (event.done !== true) {
        if (Number.isFinite(event.progress)) setProgress(event.progress)
        return
      }
      runningRef.current = false
      setRunning(false)
      if (event.error !== undefined) {
        setProgress(0)
        setError(event.error)
        toast(t('toolbox.failed', { error: event.error }))
        return
      }
      setProgress(1)
      setOutputPath(event.outputPath ?? null)
      toast(t('toolbox.done'))
    })
    return off
  }, [t])

  const chooseFile = async (): Promise<void> => {
    try {
      const [path] = await window.aurora.dialog.open('media')
      if (path === undefined) return
      setFile(path)
      setOutputPath(null)
      setError(null)
      setProgress(0)
      try {
        const info = await window.aurora.media.probe(path)
        const seconds = info.durationMs / 1000
        setDurationSec(seconds)
        setStartSec('0')
        setEndSec(seconds.toFixed(1))
      } catch (err) {
        setDurationSec(null)
        toast(t('toolbox.fileFailed', { error: errorMessage(err) }))
      }
    } catch (err) {
      toast(t('toolbox.fileFailed', { error: errorMessage(err) }))
    }
  }

  /** 按当前任务组装 options；裁剪区间非法返回 null（运行前本地拦截） */
  const optionsFor = (): ToolboxOptions | null => {
    if (task === 'convert' || task === 'extract') return { targetFormat: format }
    if (task === 'trim') {
      const start = Number.parseFloat(startSec)
      const end = Number.parseFloat(endSec)
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        start >= end ||
        end > MAX_TRIM_SEC
      ) {
        return null
      }
      return { startSec: start, endSec: end }
    }
    return {}
  }

  const run = async (): Promise<void> => {
    if (file === null || runningRef.current) return
    const options = optionsFor()
    if (options === null) {
      toast(t('toolbox.trimInvalid'))
      return
    }
    runningRef.current = true
    setRunning(true)
    setProgress(0)
    setOutputPath(null)
    setError(null)
    try {
      await window.aurora.toolbox.run({ task, path: file, options })
    } catch (err) {
      runningRef.current = false
      setRunning(false)
      toast(t('toolbox.failed', { error: errorMessage(err) }))
    }
  }

  const reveal = (): void => {
    if (outputPath === null) return
    window.aurora.toolbox.reveal(outputPath).catch((err: unknown) => {
      toast(t('toolbox.openDirFailed', { error: errorMessage(err) }))
    })
  }

  const percent = Math.round(progress * 100)

  return (
    <div data-testid="toolbox-page" className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <h2 className="text-sm font-semibold text-primary">{t('toolbox.title')}</h2>

      <Card data-testid="toolbox-file-card" className="p-4">
        <div className="flex items-center gap-3">
          <Button
            data-testid="toolbox-pick"
            variant="primary"
            size="sm"
            onClick={() => void chooseFile()}
          >
            {t('toolbox.chooseFile')}
          </Button>
          <code
            data-testid="toolbox-file"
            title={file ?? undefined}
            className="min-w-0 flex-1 truncate rounded-[8px] border border-line bg-surface-2 px-2 py-1 text-[11px] text-primary"
          >
            {file ?? t('toolbox.fileHint')}
          </code>
          {durationSec !== null && (
            <span data-testid="toolbox-duration" className="shrink-0 text-[11px] text-faint">
              {t('toolbox.fileInfo', { seconds: durationSec.toFixed(1) })}
            </span>
          )}
        </div>
      </Card>

      <div
        role="radiogroup"
        aria-label={t('toolbox.taskLabel')}
        className="grid grid-cols-2 gap-2"
      >
        {TOOLBOX_TASKS.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={task === id}
            data-testid={`toolbox-task-${id}`}
            onClick={() => setTask(id)}
            className={cn(
              'flex flex-col items-start rounded-[10px] border px-3 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/60',
              task === id
                ? 'border-accent/60 bg-surface-2 shadow'
                : 'border-line bg-surface-1 hover:border-line-strong hover:bg-surface-2'
            )}
          >
            <span className="text-xs font-medium text-primary">{t(TASK_META[id].title)}</span>
            <span className="mt-0.5 text-[11px] text-faint">{t(TASK_META[id].hint)}</span>
          </button>
        ))}
      </div>

      <Card data-testid="toolbox-params" className="p-4">
        {(task === 'convert' || task === 'extract') && (
          <label className="flex items-center gap-3 text-xs text-secondary">
            <span className="w-20 shrink-0">{t('toolbox.format')}</span>
            <select
              data-testid="toolbox-format"
              value={format}
              onChange={(event) => setFormat(event.target.value as ToolboxFormat)}
              className="h-8 rounded-[8px] border border-line bg-surface-2 px-2 text-xs text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            >
              {TOOLBOX_FORMATS.map((value) => (
                <option key={value} value={value}>
                  {value.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
        )}
        {task === 'trim' && (
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-xs text-secondary">
              <span>{t('toolbox.startSec')}</span>
              <input
                data-testid="toolbox-trim-start"
                type="number"
                min={0}
                step={0.1}
                value={startSec}
                onChange={(event) => setStartSec(event.target.value)}
                className="h-8 w-24 rounded-[8px] border border-line bg-surface-2 px-2 text-xs text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-secondary">
              <span>{t('toolbox.endSec')}</span>
              <input
                data-testid="toolbox-trim-end"
                type="number"
                min={0}
                step={0.1}
                value={endSec}
                onChange={(event) => setEndSec(event.target.value)}
                className="h-8 w-24 rounded-[8px] border border-line bg-surface-2 px-2 text-xs text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
              />
            </label>
          </div>
        )}
        {task === 'loudnorm' && (
          <p className="text-[11px] text-faint">{t('toolbox.taskLoudnormHint')}</p>
        )}
      </Card>

      <div className="flex items-center gap-3">
        <Button
          data-testid="toolbox-run"
          variant="primary"
          size="md"
          disabled={file === null || running}
          onClick={() => void run()}
        >
          {running ? t('toolbox.running') : t('toolbox.run')}
        </Button>
        {(running || progress > 0) && (
          <div className="min-w-0 flex-1">
            <div
              data-testid="toolbox-progress"
              className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
            >
              <div
                data-testid="toolbox-progress-bar"
                data-progress={percent}
                className="h-full bg-accent transition-[width] duration-150"
                style={{ width: `${percent}%` }}
              />
            </div>
            <span className="mt-1 inline-block text-[10px] tabular-nums text-secondary">
              {t('toolbox.progress', { percent })}
            </span>
          </div>
        )}
      </div>

      {outputPath !== null && (
        <Card data-testid="toolbox-output" className="p-4">
          <h3 className="text-sm font-semibold text-primary">{t('toolbox.outputTitle')}</h3>
          <div className="mt-2 flex items-center gap-3">
            <code
              data-testid="toolbox-output-path"
              title={outputPath}
              className="min-w-0 flex-1 truncate rounded-[8px] border border-line bg-surface-2 px-2 py-1 text-[11px] text-primary"
            >
              {outputPath}
            </code>
            <Button data-testid="toolbox-reveal" size="sm" onClick={reveal}>
              {t('toolbox.openDir')}
            </Button>
          </div>
        </Card>
      )}

      {error !== null && (
        <p
          data-testid="toolbox-error"
          role="alert"
          className="rounded-[8px] border border-danger/30 bg-danger/10 px-2 py-1 text-[11px] text-danger"
        >
          {t('toolbox.failed', { error })}
        </p>
      )}
    </div>
  )
}
