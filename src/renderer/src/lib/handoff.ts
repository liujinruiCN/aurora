import type { RecordEntry, SourceType } from '@shared/library'
import type { TranscriptDoc } from '@shared/transcript'

/**
 * 提词器交接（Plan 3 T9 抽出的共享帮助函数，结果面板与记录页共用）：
 * - 媒体源（audio/video 原文件、tts 合成 wav 是真实练习音频）：openFile(sourcePath)
 *   best-effort 装载媒体，失败不阻塞文稿（断链/不可探测时仅打开文稿）；
 * - 文本源（text/ocr/image）：clearMedia 清掉上一条记录残留的媒体后仅装文稿；
 * - 最后 openTranscript(doc)，返回装载结果，调用方据此跳转 /teleprompter。
 * 与 Ruling Q21 的按 sourceType 路由一致。
 */

/** 交接所需的最小播放器能力（PlayerState 子集，测试可注入桩） */
export interface HandoffPlayer {
  openFile(path: string): Promise<boolean>
  openTranscript(input: string | TranscriptDoc): Promise<boolean>
  clearMedia(): void
}

/** 交接涉及的记录字段子集 */
export type HandoffRecord = Pick<RecordEntry, 'sourceType' | 'sourcePath'>

export type HandoffMediaMode = 'auto' | 'never'

export interface HandoffOptions {
  /** auto（默认）按 sourceType 路由；never 强制仅文稿（如「仅打开提词器」） */
  media?: HandoffMediaMode
  /** 媒体装载失败时立即回调（在正文装载之前，用于内联提示） */
  onMediaUnavailable?: () => void
}

export interface HandoffOutcome {
  /** 转写正文是否装载成功（true 时调用方跳转提词器） */
  opened: boolean
  /** 媒体是否装载成功（false = 无媒体来源或断链，仅文稿可用） */
  mediaLoaded: boolean
}

/** 该来源类型是否携带真实练习媒体（audio/video 原文件或 tts 合成 wav） */
export function needsMediaFor(sourceType: SourceType): boolean {
  return sourceType === 'audio' || sourceType === 'video' || sourceType === 'tts'
}

export async function handoffToTeleprompter(
  record: HandoffRecord,
  doc: TranscriptDoc,
  player: HandoffPlayer,
  options: HandoffOptions = {}
): Promise<HandoffOutcome> {
  const withMedia = (options.media ?? 'auto') === 'auto' && needsMediaFor(record.sourceType)
  let mediaLoaded = false
  if (withMedia) {
    try {
      mediaLoaded = (await player.openFile(record.sourcePath)) === true
    } catch {
      // 断链/探测失败：仅文稿继续，不中断交接
      mediaLoaded = false
    }
    if (!mediaLoaded) options.onMediaUnavailable?.()
  } else {
    player.clearMedia()
  }
  let opened = false
  try {
    opened = (await player.openTranscript(doc)) === true
  } catch {
    opened = false
  }
  return { opened, mediaLoaded }
}
