import { useTranslation } from 'react-i18next'
import { usePlayerStore } from '../../state/player'
import { KaraokeText } from './karaoke-text'

/**
 * 提词器主舞台（Plan 2 §5.3）：从 usePlayerStore 订阅文档/偏移/展示模式/字号/时钟与播放态。
 * 无文档时给出导入提示；karaoke 模式渲染逐词填充的卡拉 OK 文本。
 */
export function TeleprompterStage(): React.JSX.Element {
  const { t } = useTranslation()
  const doc = usePlayerStore((state) => state.doc)
  const offsetMs = usePlayerStore((state) => state.offsetMs)
  const displayMode = usePlayerStore((state) => state.displayMode)
  const fontSize = usePlayerStore((state) => state.fontSize)
  const clock = usePlayerStore((state) => state.clock)
  const playing = usePlayerStore((state) => state.playing)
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

  // Task 10 在此接入 line / scroll 分支；当前三种模式都落到 karaoke 渲染。
  switch (displayMode) {
    case 'karaoke':
    case 'line':
    case 'scroll':
    default:
      return (
        <div
          data-testid="tp-stage-content"
          className="h-full w-full overflow-y-auto px-6 py-5"
        >
          <div className="mx-auto w-full max-w-3xl">
            <KaraokeText
              doc={doc}
              offsetMs={offsetMs}
              getPosition={getPosition}
              fontSize={fontSize}
              mode={displayMode}
              playing={playing}
            />
          </div>
        </div>
      )
  }
}
