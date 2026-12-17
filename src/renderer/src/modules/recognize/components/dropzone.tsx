import { useEffect, useState, type DragEvent } from 'react'
import { motion } from 'framer-motion'
import { useTranslation } from 'react-i18next'
import { ArrowDown, FolderOpen, X } from '@phosphor-icons/react'
import { Button } from '../../../components/ui/button'
import { Card } from '../../../components/ui/card'
import { cn } from '../../../lib/cn'
import { baseNameOf, fileKindOf, useRecognizeStore } from '../../../state/recognize'

/** 系统偏好「减少动态效果」：命中时箭头不再循环浮动（matchMedia 变化实时生效） */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  )
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!query) return undefined
    const onChange = (event: MediaQueryListEvent): void => setReduced(event.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  return reduced
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

/**
 * 识别页拖拽区：整卡片可拖放/点击（dialog.open('any')）。
 * 动效：向下箭头循环浮动（2.2s；respect prefers-reduced-motion）；
 * 拖入时卡片放大 1.02 + 强调描边发光。
 * 任务进行中（含启动窗口 job.id 为空）锁住换文件/移除，避免中途换参。
 */
export function Dropzone(): React.JSX.Element {
  const { t } = useTranslation()
  const file = useRecognizeStore((state) => state.file)
  const job = useRecognizeStore((state) => state.job)
  const setFile = useRecognizeStore((state) => state.setFile)
  const setError = useRecognizeStore((state) => state.setError)
  const [dragOver, setDragOver] = useState(false)
  const reducedMotion = usePrefersReducedMotion()
  /** 运行中：禁止拖放/选择/移除（任务与输入文件绑定） */
  const busy = job !== null

  const pick = async (): Promise<void> => {
    if (busy) return
    try {
      const paths = await window.aurora.dialog.open('any')
      const first = paths[0]
      if (!first) return
      // 对话框只给路径：大小未知记 0（chips 隐藏大小），种类按扩展名判定
      setFile({ path: first, name: baseNameOf(first), size: 0, kind: fileKindOf(first) })
    } catch (err) {
      console.error('recognize dialog open failed', err)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setDragOver(false)
    if (busy) return
    const dropped = event.dataTransfer.files[0]
    if (!dropped) return
    // F1：Electron 32 起 File.path 移除；经 preload webUtils.getPathForFile 取磁盘路径
    let path = ''
    try {
      path = window.aurora.file.getPathForFile(dropped)
    } catch {
      path = ''
    }
    if (!path) {
      setError(t('recognize.dropError'))
      return
    }
    setFile({ path, name: dropped.name, size: dropped.size, kind: fileKindOf(path) })
  }

  return (
    <motion.div
      animate={reducedMotion ? undefined : { scale: dragOver ? 1.02 : 1 }}
      transition={{ type: 'spring', stiffness: 320, damping: 26 }}
    >
      <Card
        data-testid="recognize-dropzone"
        data-drag-over={dragOver}
        data-busy={busy}
        role="group"
        tabIndex={0}
        aria-label={t('recognize.title')}
        aria-busy={busy}
        onClick={() => void pick()}
        onKeyDown={(event) => {
          // 只在卡片自身聚焦时接管 Enter/Space：内部按钮保留原生键盘行为，不被外层劫持
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            void pick()
          }
        }}
        onDragOver={(event) => {
          event.preventDefault()
          if (!busy) setDragOver(true)
        }}
        onDragLeave={(event) => {
          // dragleave 在子元素间移动也会冒泡触发：仅在指针真正离开卡片时清除
          const related = event.relatedTarget as Node | null
          if (!related || !event.currentTarget.contains(related)) setDragOver(false)
        }}
        onDrop={handleDrop}
        className={cn(
          'flex min-h-[380px] flex-col items-center justify-center gap-4 border-2 border-dashed p-8 text-center transition-colors',
          busy ? 'cursor-default' : 'cursor-pointer',
          dragOver
            ? 'border-accent bg-accent/10 shadow-[0_0_var(--glow-radius)_var(--heat-1)]'
            : 'border-line hover:border-line-strong'
        )}
      >
        <motion.div
          data-testid="dropzone-arrow"
          animate={reducedMotion ? undefined : { y: [0, 8, 0] }}
          transition={
            reducedMotion ? undefined : { duration: 2.2, repeat: Infinity, ease: 'easeInOut' }
          }
          className="flex h-16 w-16 items-center justify-center rounded-2xl border border-line bg-surface-2 text-accent"
        >
          <ArrowDown size={28} weight="bold" />
        </motion.div>

        <div className="flex flex-col gap-1">
          <h3 className="text-base font-semibold text-primary">{t('recognize.dropHint')}</h3>
          <p className="text-xs text-faint">{t('recognize.formatsLine')}</p>
        </div>

        {busy && (
          <p data-testid="dropzone-running" className="text-xs text-secondary">
            {t('recognize.running')}…
          </p>
        )}

        <Button
          data-testid="recognize-open"
          variant="primary"
          size="md"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation()
            void pick()
          }}
        >
          <FolderOpen size={16} />
          {t('recognize.chooseFile')}
        </Button>

        {file && (
          <div
            data-testid="file-chip"
            className="flex items-center gap-2 rounded-full border border-line bg-elevated py-1 pl-3 pr-1.5 text-xs text-primary"
            onClick={(event) => event.stopPropagation()}
          >
            <span className="max-w-[280px] truncate" title={file.path}>
              {file.name}
            </span>
            {file.size > 0 && <span className="text-faint">{formatBytes(file.size)}</span>}
            <button
              type="button"
              data-testid="file-clear"
              aria-label={t('recognize.fileClear')}
              title={t('recognize.fileClear')}
              disabled={busy}
              onClick={() => setFile(null)}
              className="flex h-5 w-5 items-center justify-center rounded-full text-secondary transition-colors hover:bg-surface-2 hover:text-primary disabled:pointer-events-none disabled:opacity-40"
            >
              <X size={11} weight="bold" />
            </button>
          </div>
        )}
      </Card>
    </motion.div>
  )
}
