import { Fragment, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { FolderOpen, PencilSimple, Play } from '@phosphor-icons/react'
import type { RecordEntry } from '@shared/library'
import type { TranscriptDoc, TranscriptSegment } from '@shared/transcript'
import type { TtsLanguage } from '@shared/tts'
import { TTS_LANGUAGES } from '@shared/tts'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import { Card } from '../../../components/ui/card'
import { handoffToTeleprompter, type HandoffMediaMode, type HandoffRecord } from '../../../lib/handoff'
import { formatTime } from '../../../lib/playback/format'
import { usePlayerStore } from '../../../state/player'
import { useToastStore } from '../../../state/toast'
import { baseNameOf, useRecognizeStore } from '../../../state/recognize'

/**
 * 词尾为 CJK（含假名/标点/全角符号）时不补空格；与提词器 KaraokeText 同口径，
 * 避免中日文段落渲染出词间空隙。
 */
const CJK_TAIL_RE = /[\u3000-\u303f\u3040-\u30ff\u4e00-\u9fff\uff00-\uffef]$/

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** 时间输入解析：空串/非有限数返回 null（调用方回退原值，绝不把空输入当 0）；负值钳制为 0。 */
function parseSec(raw: string): number | null {
  const text = raw.trim()
  if (text === '') return null
  const value = Number(text)
  return Number.isFinite(value) ? Math.max(value, 0) : null
}

/**
 * 段落级编辑（Ruling Q6：词级编辑在提词器）：
 * - 文本改动 → 词级时间失效置空，送入提词器时由 openTranscript 重新内插；
 * - 仅改起止 → 已有词按原相对位置比例重映射到新区间（uncertain 等标记保留）；
 * - speaker（Plan 6 T4）随段保留；
 * - 无变化返回原 segment（调用方不写库）。
 */
function editSegment(
  segment: TranscriptSegment,
  text: string,
  start: number,
  end: number
): TranscriptSegment {
  const textChanged = text !== segment.text
  const timesChanged = start !== segment.start || end !== segment.end
  if (!textChanged && !timesChanged) return segment
  let words = segment.words
  if (textChanged) {
    words = []
  } else if (words.length > 0) {
    const oldSpan = segment.end - segment.start
    const newSpan = end - start
    words = words.map((word) => ({
      ...word,
      start: oldSpan > 0 ? start + ((word.start - segment.start) / oldSpan) * newSpan : start,
      end: oldSpan > 0 ? start + ((word.end - segment.start) / oldSpan) * newSpan : start
    }))
  }
  return segment.speaker === undefined
    ? { text, start, end, words }
    : { text, start, end, words, speaker: segment.speaker }
}

/** 应用一次段落编辑；无实际变化返回 null（不触发写库）。 */
function applySegmentEdit(doc: TranscriptDoc, index: number, draft: EditDraft): TranscriptDoc | null {
  const segment = doc.segments[index]
  if (!segment) return null
  const start = parseSec(draft.start) ?? segment.start
  let end = parseSec(draft.end) ?? segment.end
  if (end < start) end = start
  const next = editSegment(segment, draft.text, start, end)
  if (next === segment) return null
  return { ...doc, segments: doc.segments.map((item, i) => (i === index ? next : item)) }
}

/** TTS 语言信封：识别记录语言不在支持列表（如 ja）时回退 auto。 */
function ttsLanguageOf(language: string): TtsLanguage {
  return (TTS_LANGUAGES as readonly string[]).includes(language)
    ? (language as TtsLanguage)
    : 'auto'
}

interface EditDraft {
  index: number
  text: string
  start: string
  end: string
}

/** 段落正文：有词级数组时逐词渲染（uncertain 包 `<mark>`），否则退回段文本。 */
function SegmentContent({ segment }: { segment: TranscriptSegment }): React.JSX.Element {
  if (segment.words.length === 0) return <>{segment.text}</>
  return (
    <>
      {segment.words.map((word, index) => {
        const text = word.text.trim()
        return (
          <Fragment key={index}>
            {word.uncertain ? (
              <mark className="bg-transparent text-warning">{text}</mark>
            ) : (
              text
            )}
            {!CJK_TAIL_RE.test(text) && ' '}
          </Fragment>
        )
      })}
    </>
  )
}

function MetaRow({
  label,
  value,
  testid,
  title
}: {
  label: string
  value: string
  testid: string
  title?: string
}): React.JSX.Element {
  return (
    <>
      <dt className="text-faint">{label}</dt>
      <dd
        data-testid={testid}
        title={title}
        className="min-w-0 truncate text-right font-mono text-[11px] tabular-nums text-primary"
      >
        {value}
      </dd>
    </>
  )
}

/**
 * 识别结果面板（Plan 3 T8）：左列段落列表（时间 + 文本 + 段落级编辑），
 * 右列元信息（引擎/语言/时长/词数/指纹短码/材料状态）+ 输出文件列表（定位到文件夹）
 * + 底部「送入提词器播放」/「TTS 合成后练习」/「仅打开提词器」。
 *
 * 送入规则（控制器裁定 Q21，按 sourceType 路由）：
 * - mediaSource（audio/video）或 tts（合成 wav 是真实练习音频，wantsMedia）：
 *   openFile(record.sourcePath)（best-effort，失败内联提示「媒体不可用，仅打开文稿」）→ openTranscript(doc) → 跳转；
 * - text/ocr 无词正文且文本非空：主按钮让位给「TTS 合成后练习」（synthesize → openFile(wav) → openTranscript → 跳转）；
 * - 其余（text/ocr 有词）：clearMedia() 清掉上一条记录残留的媒体 → openTranscript(doc) → 跳转；
 * - 「仅打开提词器」：始终 clearMedia() → openTranscript(doc) → 跳转。
 */
export function ResultPanel(): React.JSX.Element | null {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const result = useRecognizeStore((state) => state.result)
  const setResultDoc = useRecognizeStore((state) => state.setResultDoc)
  const setError = useRecognizeStore((state) => state.setError)
  const [editing, setEditing] = useState<EditDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState(false)
  /** 媒体装载失败的内联提示（不阻塞文稿装载/跳转）：如「媒体不可用，仅打开文稿」。 */
  const [mediaNotice, setMediaNotice] = useState<string | null>(null)

  if (result === null) return null
  const { record, isNewMaterial, outputs, doc } = result
  const docHasWords = doc !== null && doc.segments.some((segment) => segment.words.length > 0)
  const joinedText =
    doc === null ? '' : doc.segments.map((segment) => segment.text).join('\n').trim()
  const mediaSource = record.sourceType === 'audio' || record.sourceType === 'video'
  /** 送入时是否装载真实媒体：audio/video 原文件，或 tts 合成 wav（Q21 澄清：练习音频真实存在） */
  const wantsMedia = mediaSource || record.sourceType === 'tts'
  /** 无媒体 + 无词 + 文本非空：主按钮让位给「TTS 合成后练习」（文本为空时整体隐藏） */
  const showTtsPractice = !wantsMedia && joinedText !== '' && !docHasWords

  const startEdit = (index: number, segment: TranscriptSegment): void => {
    setEditing({
      index,
      text: segment.text,
      start: String(segment.start),
      end: String(segment.end)
    })
  }

  const applyEdit = async (): Promise<void> => {
    if (editing === null || doc === null) return
    const nextDoc = applySegmentEdit(doc, editing.index, editing)
    if (nextDoc === null) {
      setEditing(null)
      return
    }
    setSaving(true)
    try {
      const updated: RecordEntry = await window.aurora.library.updateTranscript(record.id, nextDoc)
      setResultDoc(nextDoc, updated)
      setEditing(null)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const reveal = async (path: string): Promise<void> => {
    try {
      await window.aurora.recognition.revealOutputs(path)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  /**
   * 交接给提词器（共享帮助函数 handoff.ts，Ruling Q21 路由）：
   * 媒体源先 best-effort 装载媒体（失败仅内联提示、继续文稿），文本源先清残留媒体；
   * 正文装载成功才跳转。
   */
  const handoffRecord = async (
    nextRecord: HandoffRecord,
    nextDoc: TranscriptDoc,
    media: HandoffMediaMode = 'auto'
  ): Promise<boolean> => {
    const outcome = await handoffToTeleprompter(nextRecord, nextDoc, usePlayerStore.getState(), {
      media,
      onMediaUnavailable: () => setMediaNotice(t('recognize.mediaUnavailable'))
    })
    if (outcome.opened) navigate('/teleprompter')
    return outcome.opened
  }

  const ttsThenPractice = async (): Promise<void> => {
    if (doc === null) return
    setBusy(true)
    setMediaNotice(null)
    try {
      const synthesized = await window.aurora.tts.synthesize({
        text: doc.segments.map((segment) => segment.text).join('\n'),
        language: ttsLanguageOf(record.language),
        titleHint: record.title
      })
      // Ruling R5：sherpa worker 失败已降级系统语音 → 全局 toast 提示后照常交接
      // （toast 由 App 根部渲染，跳转提词器后仍可见）
      if (synthesized.degraded === 'sapi') useToastStore.getState().show(t('recognize.ttsDegraded'))
      await handoffRecord(synthesized.record, synthesized.doc)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  /** 主「送入提词器」按 sourceType 路由（Q21）：媒体先装载，文本无词走 TTS，其余清媒体后仅装文稿 */
  const handleSendToTeleprompter = async (): Promise<void> => {
    if (doc === null) return
    setBusy(true)
    setMediaNotice(null)
    try {
      if (wantsMedia) {
        await handoffRecord(record, doc)
        return
      }
      if (joinedText !== '' && !docHasWords) {
        await ttsThenPractice()
        return
      }
      await handoffRecord(record, doc)
    } finally {
      setBusy(false)
    }
  }

  const openOnly = async (): Promise<void> => {
    if (doc === null) return
    setBusy(true)
    setMediaNotice(null)
    try {
      // 仅文稿：强制清掉可能残留的媒体（上一条记录的音频/时钟）后装文稿
      await handoffRecord(record, doc, 'never')
    } finally {
      setBusy(false)
    }
  }

  const inputClass =
    'rounded-[8px] border border-line bg-surface-1 px-2 py-1 font-mono text-xs tabular-nums text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

  return (
    <div
      data-testid="result-panel"
      className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_320px] gap-4"
    >
      <Card className="flex min-h-0 flex-col p-4">
        <h3 className="text-sm font-semibold text-primary">{t('recognize.result.title')}</h3>
        {doc === null || doc.segments.length === 0 ? (
          <p data-testid="result-no-transcript" className="mt-3 text-xs text-faint">
            {t('recognize.result.noTranscript')}
          </p>
        ) : (
          <div
            data-testid="result-segments"
            className="mt-2 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1"
          >
            {doc.segments.map((segment, index) =>
              editing !== null && editing.index === index ? (
                <div
                  key={index}
                  data-testid="segment-edit-form"
                  className="rounded-[var(--radius-md)] border border-accent/40 bg-surface-2 p-2"
                >
                  <textarea
                    data-testid="segment-edit-text"
                    aria-label={t('recognize.result.segmentText')}
                    rows={3}
                    value={editing.text}
                    onChange={(event) =>
                      setEditing({ ...editing, text: event.target.value })
                    }
                    className="w-full resize-y rounded-[8px] border border-line bg-surface-1 px-2 py-1.5 text-sm text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
                  />
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <label className="flex flex-col gap-1 text-[11px] text-secondary">
                      <span>{t('recognize.result.segmentStart')}</span>
                      <input
                        data-testid="segment-edit-start"
                        aria-label={t('recognize.result.segmentStart')}
                        type="number"
                        step={0.01}
                        min={0}
                        value={editing.start}
                        onChange={(event) =>
                          setEditing({ ...editing, start: event.target.value })
                        }
                        className={`${inputClass} w-24 text-right`}
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-[11px] text-secondary">
                      <span>{t('recognize.result.segmentEnd')}</span>
                      <input
                        data-testid="segment-edit-end"
                        aria-label={t('recognize.result.segmentEnd')}
                        type="number"
                        step={0.01}
                        min={0}
                        value={editing.end}
                        onChange={(event) => setEditing({ ...editing, end: event.target.value })}
                        className={`${inputClass} w-24 text-right`}
                      />
                    </label>
                    <div className="ml-auto flex items-center gap-2">
                      <Button
                        data-testid="segment-edit-cancel"
                        variant="ghost"
                        size="sm"
                        onClick={() => setEditing(null)}
                      >
                        {t('recognize.cancelEdit')}
                      </Button>
                      <Button
                        data-testid="segment-edit-apply"
                        variant="primary"
                        size="sm"
                        disabled={saving}
                        onClick={() => void applyEdit()}
                      >
                        {t('recognize.applyEdit')}
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  key={index}
                  data-testid="result-segment"
                  className="flex items-start gap-3 rounded-[var(--radius-md)] border border-line/60 bg-surface-2/40 px-3 py-2"
                >
                  {/* Plan 6 T4：说话人 chip（1 起；无标记不渲染） */}
                  {segment.speaker !== undefined && (
                    <Badge data-testid="segment-speaker" tone="neutral" className="mt-0.5 shrink-0">
                      {t('recognize.speakerChip', { n: segment.speaker })}
                    </Badge>
                  )}
                  <span className="mt-0.5 shrink-0 font-mono text-[11px] tabular-nums text-faint">
                    {formatTime(segment.start)} – {formatTime(segment.end)}
                  </span>
                  <p className="min-w-0 flex-1 text-sm leading-relaxed text-primary">
                    <SegmentContent segment={segment} />
                  </p>
                  <Button
                    data-testid="segment-edit"
                    variant="ghost"
                    size="sm"
                    aria-label={t('recognize.editSegment')}
                    title={t('recognize.editSegment')}
                    onClick={() => startEdit(index, segment)}
                  >
                    <PencilSimple size={13} />
                  </Button>
                </div>
              )
            )}
          </div>
        )}
      </Card>

      <Card className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-primary">{record.title}</span>
          <Badge
            data-testid="material-badge"
            tone={isNewMaterial ? 'accent' : 'neutral'}
          >
            {isNewMaterial
              ? t('recognize.result.materialNew')
              : t('recognize.result.materialExisting')}
          </Badge>
        </div>

        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
          <MetaRow label={t('recognize.result.engine')} value={record.engine} testid="result-engine" />
          <MetaRow
            label={t('recognize.result.language')}
            value={record.language}
            testid="result-language"
          />
          <MetaRow
            label={t('recognize.result.duration')}
            value={formatTime(record.durationMs / 1000)}
            testid="result-duration"
          />
          <MetaRow
            label={t('recognize.result.wordCount')}
            value={String(record.wordCount)}
            testid="result-word-count"
          />
          <MetaRow
            label={t('recognize.result.fingerprint')}
            value={record.fingerprint.slice(0, 8)}
            testid="result-fingerprint"
            title={record.fingerprint}
          />
        </dl>

        <div className="flex flex-col gap-1 border-t border-line pt-3">
          <span className="text-xs font-medium text-secondary">
            {t('recognize.result.outputs')}
          </span>
          {outputs.length === 0 ? (
            <p data-testid="outputs-empty" className="text-[11px] text-faint">
              {t('recognize.result.outputsEmpty')}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {outputs.map((path) => (
                <li key={path} data-testid="output-item" className="flex items-center gap-1">
                  <span
                    className="min-w-0 flex-1 truncate text-[11px] text-primary"
                    title={path}
                  >
                    {baseNameOf(path)}
                  </span>
                  <Button
                    data-testid="output-reveal"
                    variant="ghost"
                    size="sm"
                    aria-label={t('recognize.result.reveal')}
                    title={t('recognize.result.reveal')}
                    onClick={() => void reveal(path)}
                  >
                    <FolderOpen size={13} />
                    {t('recognize.result.reveal')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-auto flex flex-col gap-2 border-t border-line pt-3">
          {mediaNotice !== null && (
            <p data-testid="media-notice" role="status" className="text-[11px] text-warning">
              {mediaNotice}
            </p>
          )}
          {doc !== null && docHasWords && (
            <Button
              data-testid="send-to-teleprompter"
              variant="primary"
              size="md"
              disabled={busy}
              onClick={() => void handleSendToTeleprompter()}
            >
              <Play size={15} />
              {t('recognize.sendToTeleprompter')}
            </Button>
          )}
          {doc !== null && showTtsPractice && (
            <Button
              data-testid="tts-practice"
              variant="primary"
              size="md"
              disabled={busy}
              onClick={() => void ttsThenPractice()}
            >
              {t('recognize.ttsThenPractice')}
            </Button>
          )}
          {doc !== null && (
            <Button
              data-testid="open-only"
              variant="subtle"
              size="md"
              disabled={busy}
              onClick={() => void openOnly()}
            >
              {t('recognize.openOnly')}
            </Button>
          )}
        </div>
      </Card>
    </div>
  )
}
