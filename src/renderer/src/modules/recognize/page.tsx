import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from '@phosphor-icons/react'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { cn } from '../../lib/cn'
import { useRecognizeStore } from '../../state/recognize'
import { Dropzone } from './components/dropzone'
import { ParamsPanel } from './components/params-panel'
import { ResultPanel } from './components/result-panel'

/**
 * 识别工作台（Plan 3 T7/T8）：无结果时 = 动效拖拽区 + 参数面板；
 * 识别成功（job===null 且 result 存在）后主区切换为结果面板，拖拽区隐藏，
 * 顶部「再识别一段」重置回拖拽态。事件驱动的 toast/error 条始终由 store 状态渲染。
 */
export default function RecognizePage(): React.JSX.Element {
  const { t } = useTranslation()
  const job = useRecognizeStore((state) => state.job)
  const result = useRecognizeStore((state) => state.result)
  const error = useRecognizeStore((state) => state.error)
  const toast = useRecognizeStore((state) => state.toast)
  const init = useRecognizeStore((state) => state.init)
  const reset = useRecognizeStore((state) => state.reset)
  const setFile = useRecognizeStore((state) => state.setFile)
  const clearError = useRecognizeStore((state) => state.clearError)
  const dismissToast = useRecognizeStore((state) => state.dismissToast)
  const showResult = job === null && result !== null

  // 挂载即初始化：事件订阅（模块级单例守卫）+ 引擎可用性
  useEffect(() => {
    void init()
  }, [init])

  return (
    <div className="mx-auto flex h-full max-w-5xl flex-col gap-4">
      <div className="flex min-h-[20px] items-center justify-between gap-3">
        <h2 data-testid="recognize-title" className="text-sm font-semibold text-primary">
          {t('recognize.title')}
        </h2>
        {job && (
          <span
            data-testid="recognize-progress"
            className="font-mono text-[11px] tabular-nums text-secondary"
          >
            {t(`recognize.phase.${job.phase}`)} · {Math.round(job.progress * 100)}%
          </span>
        )}
      </div>

      {error !== null && (
        <div
          data-testid="recognize-error"
          className="flex items-center gap-2 rounded-[var(--radius-md)] border border-danger/30 bg-danger/10 py-1 pl-3 pr-1"
        >
          <span className="min-w-0 flex-1 truncate text-xs text-danger">{error}</span>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('recognize.errorDismiss')}
            title={t('recognize.errorDismiss')}
            onClick={clearError}
          >
            <X size={14} />
          </Button>
        </div>
      )}

      {toast !== null && (
        <div
          data-testid="recognize-toast"
          role="status"
          className={cn(
            'flex items-start gap-2 rounded-[var(--radius-md)] border py-2 pl-3 pr-1',
            toast.variant === 'success'
              ? 'border-positive/30 bg-positive/10'
              : 'border-accent/30 bg-accent/10'
          )}
        >
          <div className="min-w-0 flex-1">
            <p
              className={cn(
                'text-xs',
                toast.variant === 'success' ? 'text-positive' : 'text-accent'
              )}
            >
              {t(`recognize.toast.${toast.message}`)}
            </p>
            {toast.duplicate && (
              <p data-testid="recognize-toast-dup" className="mt-0.5 text-[11px] text-warning">
                {t('recognize.toast.duplicate')}
              </p>
            )}
          </div>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('recognize.errorDismiss')}
            title={t('recognize.errorDismiss')}
            onClick={dismissToast}
          >
            <X size={14} />
          </Button>
        </div>
      )}

      {showResult ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="flex justify-end">
            <Button
              data-testid="recognize-again"
              variant="subtle"
              size="sm"
              onClick={() => {
                // 结果已消费：整体复位回拖拽态（清结果 + 清文件选择）
                reset()
                setFile(null)
              }}
            >
              {t('recognize.result.recognizeAgain')}
            </Button>
          </div>
          <ResultPanel />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_320px] gap-4">
          <div className="flex min-h-0 flex-col">
            <Dropzone />
          </div>
          <Card data-testid="recognize-params-card" className="overflow-y-auto p-4">
            <ParamsPanel />
          </Card>
        </div>
      )}
    </div>
  )
}
