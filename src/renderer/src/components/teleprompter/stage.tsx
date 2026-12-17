import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TranscriptDoc, TranscriptWord } from '@shared/transcript'
import { usePlayerStore } from '../../state/player'
import { flattenDoc } from '../../lib/teleprompter/active'
import { mergeWordWithNext, retimeWord, setWordText, splitWord } from '../../lib/teleprompter/edit'
import { Button } from '../ui/button'
import { KaraokeText } from './karaoke-text'
import { LineMode } from './line-mode'
import { ScrollMode } from './scroll-mode'

/** 词时间微调步长（秒）。 */
const NUDGE_SEC = 0.05
/** 时间输入框保留两位小数的显示格式。 */
const formatSec = (value: number): string => (Math.round(value * 100) / 100).toFixed(2)

export interface WordEditorProps {
  doc: TranscriptDoc
  /** 全局词索引（与舞台 data-wi / edit.ts 一致）。 */
  wordIndex: number
  word: TranscriptWord
  /** 段内存在下一个词时才允许合并。 */
  canMerge: boolean
  /** 至少两个码点才允许拆分。 */
  canSplit: boolean
  /** 取消/应用后关闭（Stage 负责把选中态置 null）。 */
  onClose(): void
}

/**
 * 词编辑内联面板（T11）：文本、起止时间、±50ms 微调、合并下词、拆分、应用、取消。
 * 采用底部浮动卡片而非 Radix Popover，控制复杂度；面板挂在 stage 内部相对定位容器下。
 * ±50ms 与文本/时间输入都只改草稿，点「应用」才落库（edit 纯函数产新 doc → attachTranscriptDoc）。
 */
export function WordEditor({
  doc,
  wordIndex,
  word,
  canMerge,
  canSplit,
  onClose
}: WordEditorProps): React.JSX.Element {
  const { t } = useTranslation()
  const attachTranscriptDoc = usePlayerStore((state) => state.attachTranscriptDoc)
  // 组件以 wordIndex 为 key 挂载，换词即重置草稿；应用后选中态清空，面板随之卸载。
  const [text, setText] = useState(word.text)
  const [startText, setStartText] = useState(formatSec(word.start))
  const [endText, setEndText] = useState(formatSec(word.end))

  const nudge = (deltaSec: number): void => {
    const start = Number(startText)
    const end = Number(endText)
    if (!Number.isFinite(start) || !Number.isFinite(end)) return
    setStartText(formatSec(start + deltaSec))
    setEndText(formatSec(end + deltaSec))
  }

  const apply = (): void => {
    let nextDoc = doc
    if (text.trim() !== word.text) nextDoc = setWordText(nextDoc, wordIndex, text)
    const start = Number(startText)
    const end = Number(endText)
    if (
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      (start !== word.start || end !== word.end)
    ) {
      nextDoc = retimeWord(nextDoc, wordIndex, start, end)
    }
    // attachTranscriptDoc 会把 selectedWordIndex 清空，面板随之关闭
    if (nextDoc !== doc) attachTranscriptDoc(nextDoc)
    else onClose()
  }

  const inputClass =
    'h-7 rounded-[8px] border border-line bg-surface-2 px-2 font-mono text-xs tabular-nums text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60'

  return (
    <div
      data-testid="word-editor"
      role="dialog"
      aria-label={t('teleprompter.wordEditor.title')}
      className="absolute inset-x-0 bottom-3 z-30 mx-auto w-[min(94%,620px)] rounded-[var(--radius-lg)] border border-line-strong bg-elevated p-3 shadow-[var(--shadow-card)] backdrop-blur-xl"
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs font-semibold text-primary">
          {t('teleprompter.wordEditor.title')}
        </span>
        <span className="min-w-0 truncate font-mono text-[11px] text-faint">{word.text}</span>
      </div>

      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="flex min-w-40 flex-1 flex-col gap-1 text-[11px] text-secondary">
          <span>text</span>
          <input
            data-testid="word-text"
            aria-label="text"
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={`${inputClass} w-full`}
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-secondary">
          <span>start</span>
          <input
            data-testid="word-start"
            aria-label="start"
            type="number"
            step={0.01}
            min={0}
            value={startText}
            onChange={(e) => setStartText(e.target.value)}
            className={`${inputClass} w-20 text-right`}
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-secondary">
          <span>end</span>
          <input
            data-testid="word-end"
            aria-label="end"
            type="number"
            step={0.01}
            min={0}
            value={endText}
            onChange={(e) => setEndText(e.target.value)}
            className={`${inputClass} w-20 text-right`}
          />
        </label>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          data-testid="word-nudge-back"
          variant="subtle"
          size="sm"
          onClick={() => nudge(-NUDGE_SEC)}
        >
          −50ms
        </Button>
        <Button
          data-testid="word-nudge-fwd"
          variant="subtle"
          size="sm"
          onClick={() => nudge(NUDGE_SEC)}
        >
          +50ms
        </Button>
        <Button
          data-testid="word-merge"
          variant="subtle"
          size="sm"
          disabled={!canMerge}
          onClick={() => attachTranscriptDoc(mergeWordWithNext(doc, wordIndex))}
        >
          {t('teleprompter.wordEditor.mergeNext')}
        </Button>
        <Button
          data-testid="word-split"
          variant="subtle"
          size="sm"
          disabled={!canSplit}
          onClick={() => attachTranscriptDoc(splitWord(doc, wordIndex))}
        >
          {t('teleprompter.wordEditor.splitWord')}
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <Button data-testid="word-cancel" variant="ghost" size="sm" onClick={onClose}>
            {t('teleprompter.wordEditor.cancelEdit')}
          </Button>
          <Button data-testid="word-apply" variant="primary" size="sm" onClick={apply}>
            {t('teleprompter.wordEditor.applyEdit')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/**
 * 提词器主舞台（Plan 2 §5.3）：从 usePlayerStore 订阅文档/偏移/展示模式/字号/滚动速度/时钟与播放态。
 * 无文档或无词级时间时给出导入提示；三模式分别渲染 karaoke / line / scroll 组件。
 * T11：karaoke / scroll 下暂停时点击词 → 选中并打开 WordEditor；播放中点击被忽略，不打断播放。
 */
export function TeleprompterStage(): React.JSX.Element {
  const { t } = useTranslation()
  const doc = usePlayerStore((state) => state.doc)
  const offsetMs = usePlayerStore((state) => state.offsetMs)
  const displayMode = usePlayerStore((state) => state.displayMode)
  const fontSize = usePlayerStore((state) => state.fontSize)
  const scrollSpeed = usePlayerStore((state) => state.scrollSpeed)
  const clock = usePlayerStore((state) => state.clock)
  const playing = usePlayerStore((state) => state.playing)
  const selectedWordIndex = usePlayerStore((state) => state.selectedWordIndex)
  const selectWord = usePlayerStore((state) => state.selectWord)
  const wordCount = doc ? doc.segments.reduce((n, s) => n + s.words.length, 0) : 0

  // 无文档或无词级时间（如 SRT/VTT 导入未内插）时都给出导入提示，避免舞台静默空白。
  if (!doc || wordCount === 0) {
    return (
      <div className="flex h-full w-full items-center justify-center p-6">
        <p data-testid="tp-stage-hint" className="text-sm text-secondary">
          {t('teleprompter.loadedHint')}
        </p>
      </div>
    )
  }

  const getPosition = (): number => (clock ? clock.getPosition() : 0)

  // 播放中点击词一律忽略：保持播放/涂色状态干净，只允许暂停时编辑
  const handleWordClick = (wordIndex: number): void => {
    if (playing) return
    selectWord(wordIndex)
  }

  const content = ((): React.JSX.Element => {
    switch (displayMode) {
      case 'line':
        return (
          <div data-testid="tp-stage-content" className="h-full w-full overflow-hidden px-6 py-5">
            <div className="mx-auto h-full w-full max-w-3xl">
              <LineMode
                doc={doc}
                offsetMs={offsetMs}
                getPosition={getPosition}
                fontSize={fontSize}
                playing={playing}
              />
            </div>
          </div>
        )
      case 'scroll':
        return (
          <div data-testid="tp-stage-content" className="h-full w-full">
            <div className="mx-auto h-full w-full max-w-3xl">
              <ScrollMode
                doc={doc}
                offsetMs={offsetMs}
                getPosition={getPosition}
                fontSize={fontSize}
                playing={playing}
                scrollSpeed={scrollSpeed}
                selectedWordIndex={selectedWordIndex}
                onWordClick={handleWordClick}
              />
            </div>
          </div>
        )
      case 'karaoke':
      default:
        return (
          <div data-testid="tp-stage-content" className="h-full w-full overflow-y-auto px-6 py-5">
            <div className="mx-auto w-full max-w-3xl">
              <KaraokeText
                doc={doc}
                offsetMs={offsetMs}
                getPosition={getPosition}
                fontSize={fontSize}
                playing={playing}
                selectedWordIndex={selectedWordIndex}
                onWordClick={handleWordClick}
              />
            </div>
          </div>
        )
    }
  })()

  // 选中词的位置信息：全局索引 → 词对象 + 段内位置（合并/拆分按钮的可用性）
  const flat = selectedWordIndex !== null ? flattenDoc(doc) : null
  const selectedWord =
    flat && selectedWordIndex !== null && selectedWordIndex >= 0
      ? flat.words[selectedWordIndex]
      : undefined
  const selectedSegIndex =
    flat && selectedWordIndex !== null ? flat.segOf[selectedWordIndex] : undefined
  const segWordIndices =
    flat && selectedSegIndex !== undefined ? (flat.segWords[selectedSegIndex] ?? []) : []
  const posInSeg = selectedWordIndex !== null ? segWordIndices.indexOf(selectedWordIndex) : -1
  const canMerge = posInSeg >= 0 && posInSeg < segWordIndices.length - 1
  const canSplit = selectedWord !== undefined && Array.from(selectedWord.text).length >= 2
  // line 模式不参与词编辑（舞台只显示当前段与邻段，点击语义会让用户误编辑不可见的词）
  const editorOpen =
    displayMode !== 'line' && selectedWord !== undefined && selectedWordIndex !== null

  return (
    <div className="relative h-full w-full">
      {content}
      {editorOpen && (
        <WordEditor
          key={selectedWordIndex}
          doc={doc}
          wordIndex={selectedWordIndex}
          word={selectedWord}
          canMerge={canMerge}
          canSplit={canSplit}
          onClose={() => selectWord(null)}
        />
      )}
    </div>
  )
}
