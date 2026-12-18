import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { GearSix } from '@phosphor-icons/react'
import type { EngineId, OutputFormat, RecognitionBackend } from '@shared/recognition'
import { OUTPUT_FORMATS } from '@shared/recognition'
import { Button } from '../../../components/ui/button'
import { useRecognizeStarting, useRecognizeStore } from '../../../state/recognize'

const BACKENDS: RecognitionBackend[] = ['auto', 'text', 'stt', 'ocr']

const LANGUAGES = ['auto', 'zh', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'ru'] as const

type SwitchKey = 'timestamps' | 'markUncertain' | 'punctuation' | 'normalizeText'

const SWITCHES: Array<{ key: SwitchKey; testid: string; labelKey: string }> = [
  { key: 'timestamps', testid: 'opt-timestamps', labelKey: 'recognize.options.swTimestamps' },
  { key: 'markUncertain', testid: 'opt-uncertain', labelKey: 'recognize.options.swUncertain' },
  { key: 'punctuation', testid: 'opt-punct', labelKey: 'recognize.options.swPunct' },
  { key: 'normalizeText', testid: 'opt-normalize', labelKey: 'recognize.options.swNormalize' }
]

const controlClass =
  'h-9 w-full rounded-[10px] border border-line bg-surface-2 px-2 text-sm text-primary outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/60'

/**
 * 识别参数面板（Plan 3 T7）：引擎/语言/后端/输出格式/开关 + 开始/取消。
 * 引擎来自 recognition:engines（后端真相）+ models:list 资产提示（whisper-* 模型缺失时提示去设置）。
 */
export function ParamsPanel(): React.JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const options = useRecognizeStore((state) => state.options)
  const engines = useRecognizeStore((state) => state.engines)
  const diarization = useRecognizeStore((state) => state.diarization)
  const file = useRecognizeStore((state) => state.file)
  const job = useRecognizeStore((state) => state.job)
  const patchOptions = useRecognizeStore((state) => state.patchOptions)
  const setDiarize = useRecognizeStore((state) => state.setDiarize)
  const start = useRecognizeStore((state) => state.start)
  const cancel = useRecognizeStore((state) => state.cancel)

  const selectedEngine = engines.find((engine) => engine.id === options.engine)
  const showEngineHint =
    selectedEngine !== undefined &&
    (!selectedEngine.available || selectedEngine.modelPresent === false)
  // R2：sherpa 质量引擎无词级时间戳 → 选中时提示「近似时间轴」
  const showApproxTimeline = selectedEngine?.approxTimeline === true
  // 至少一种输出格式 + 有文件 + 无运行中任务（含启动窗口）才可开始
  const canStart = file !== null && job === null && options.outputs.length > 0
  // 启动窗口：job 已建立但 jobId 未回，取消无从发起 → 按钮可见但禁用
  const starting = useRecognizeStarting()
  const allFormats = options.outputs.length === OUTPUT_FORMATS.length

  const toggleFormat = (format: OutputFormat, checked: boolean): void => {
    const next = checked
      ? [...options.outputs, format]
      : options.outputs.filter((item) => item !== format)
    patchOptions({ outputs: next })
  }

  const toggleSwitch = (key: SwitchKey, checked: boolean): void => {
    patchOptions({ [key]: checked })
  }

  return (
    <div data-testid="params-panel" className="flex h-full flex-col gap-4">
      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-secondary">{t('recognize.options.engine')}</span>
        <select
          data-testid="engine-select"
          aria-label={t('recognize.options.engine')}
          value={options.engine}
          onChange={(event) => patchOptions({ engine: event.target.value as EngineId })}
          className={controlClass}
        >
          {engines.length === 0 && (
            <option value={options.engine}>{t('recognize.enginesLoading')}</option>
          )}
          {engines.map((engine) => (
            <option key={engine.id} value={engine.id} disabled={!engine.available}>
              {engine.label}
              {engine.available ? '' : ` · ${t('recognize.unavailable')}`}
            </option>
          ))}
        </select>
      </label>

      {showApproxTimeline && (
        <p
          data-testid="approx-timeline-hint"
          title={t('recognize.approxTimelineNote')}
          className="rounded-[var(--radius-md)] border border-line bg-surface-2 px-3 py-2 text-[11px] leading-relaxed text-secondary"
        >
          {t('recognize.approxTimeline')}
        </p>
      )}

      {showEngineHint && selectedEngine && (
        <div
          data-testid="engine-hint"
          className="rounded-[var(--radius-md)] border border-warning/30 bg-warning/10 px-3 py-2 text-[11px] leading-relaxed text-warning"
        >
          <p>
            {selectedEngine.modelPresent === false
              ? t('recognize.modelHint')
              : (selectedEngine.reason ?? t('recognize.unavailable'))}
          </p>
          <button
            type="button"
            data-testid="engine-hint-settings"
            onClick={() => navigate('/settings')}
            className="mt-1 inline-flex items-center gap-1 text-accent hover:underline"
          >
            <GearSix size={12} />
            {t('recognize.modelHintAction')}
          </button>
        </div>
      )}

      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-secondary">{t('recognize.options.language')}</span>
        <select
          data-testid="lang-select"
          aria-label={t('recognize.options.language')}
          value={options.language}
          onChange={(event) => patchOptions({ language: event.target.value })}
          className={controlClass}
        >
          {LANGUAGES.map((language) => (
            <option key={language} value={language}>
              {t(`recognize.lang.${language}`)}
            </option>
          ))}
        </select>
      </label>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-xs font-medium text-secondary">
          {t('recognize.options.backend')}
        </legend>
        <div role="radiogroup" className="grid grid-cols-2 gap-x-3 gap-y-1.5">
          {BACKENDS.map((backend) => (
            <label key={backend} className="flex items-center gap-1.5 text-xs text-secondary">
              <input
                data-testid={`backend-${backend}`}
                type="radio"
                name="recognize-backend"
                value={backend}
                checked={options.backend === backend}
                onChange={() => patchOptions({ backend })}
                className="accent-[var(--accent)]"
              />
              {t(`recognize.backend.${backend}`)}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-xs font-medium text-secondary">
          {t('recognize.options.outputs')}
        </legend>
        <div className="grid grid-cols-3 gap-x-3 gap-y-1.5">
          {OUTPUT_FORMATS.map((format) => (
            <label key={format} className="flex items-center gap-1.5 text-xs text-secondary">
              <input
                data-testid={`fmt-${format}`}
                type="checkbox"
                checked={options.outputs.includes(format)}
                onChange={(event) => toggleFormat(format, event.target.checked)}
                className="accent-[var(--accent)]"
              />
              {format.toUpperCase()}
            </label>
          ))}
          <label className="flex items-center gap-1.5 text-xs text-accent">
            <input
              data-testid="fmt-all"
              type="checkbox"
              checked={allFormats}
              onChange={(event) =>
                patchOptions({ outputs: event.target.checked ? [...OUTPUT_FORMATS] : [] })
              }
              className="accent-[var(--accent)]"
            />
            {t('recognize.options.allFormats')}
          </label>
        </div>
      </fieldset>

      <div className="flex flex-col gap-2 border-t border-line pt-3">
        {/* Plan 6 T4 / issue #9：说话人分离（模型就绪才可开启；默认开，Ruling U6） */}
        <label
          className={`flex items-center justify-between gap-2 text-xs text-secondary ${
            diarization.available ? '' : 'opacity-60'
          }`}
          title={
            diarization.available
              ? t('recognize.options.diarizeHint')
              : t('recognize.options.diarizeUnavailable')
          }
        >
          <span className="flex items-center gap-1.5">
            <input
              data-testid="opt-diarize"
              type="checkbox"
              checked={options.diarize}
              disabled={!diarization.available}
              onChange={(event) => setDiarize(event.target.checked)}
              className="accent-[var(--accent)]"
            />
            {t('recognize.options.swDiarize')}
          </span>
          <span data-testid="opt-diarize-hint" className="text-right text-[10px] text-faint">
            {diarization.available
              ? t('recognize.options.diarizeHint')
              : t('recognize.options.diarizeUnavailable')}
          </span>
        </label>
        {SWITCHES.map(({ key, testid, labelKey }) => (
          <label key={key} className="flex items-center gap-1.5 text-xs text-secondary">
            <input
              data-testid={testid}
              type="checkbox"
              checked={options[key]}
              onChange={(event) => toggleSwitch(key, event.target.checked)}
              className="accent-[var(--accent)]"
            />
            {t(labelKey)}
          </label>
        ))}
        {/* Plan 6 T3 / issue #8：默认自然句成段，词级切分仅显式开启 */}
        <label className="flex items-start gap-1.5 text-xs text-secondary">
          <input
            data-testid="opt-wordlevel"
            type="checkbox"
            checked={options.wordSplit === true}
            onChange={(event) => patchOptions({ wordSplit: event.target.checked })}
            className="accent-[var(--accent)]"
          />
          <span className="flex flex-col gap-0.5">
            {t('recognize.options.swWordSplit')}
            <span
              data-testid="opt-wordlevel-hint"
              className="text-[10px] leading-relaxed text-faint"
            >
              {t('recognize.options.wordSplitHint')}
            </span>
          </span>
        </label>
      </div>

      <div className="mt-auto flex gap-2 pt-2">
        {job === null ? (
          <Button
            data-testid="start-btn"
            variant="primary"
            size="md"
            disabled={!canStart}
            onClick={() => void start()}
            className="flex-1"
          >
            {t('recognize.start')}
          </Button>
        ) : (
          <Button
            data-testid="cancel-btn"
            variant="subtle"
            size="md"
            disabled={starting}
            onClick={() => void cancel()}
            className="flex-1"
          >
            {t('recognize.cancel')}
          </Button>
        )}
      </div>
    </div>
  )
}
