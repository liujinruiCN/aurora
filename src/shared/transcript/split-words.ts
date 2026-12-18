import type { TranscriptDoc, TranscriptSegment } from '../transcript'

/**
 * 词级切分（RecognitionOptions.wordSplit，Plan 6 T3 / issue #8，Ruling U1）：
 * 每个词独立成段 `{ text: word.text, start, end, words: [word] }`，还原旧 `-ml 1 -sow`
 * 的逐词分段形态（自然句子分组在此选项下**有意丢弃**）。
 *
 * - 纯函数：返回新文档，原文档不被修改；version/language 原样保留；
 * - 段顺序保持不变（文档序 + 段内词序），不重新排序；
 * - 无词的段（text/ocr 导入、或 timestamps:false 的识别段）**原样保留**，避免切分丢内容；
 * - 词对象原样复用以保留 conf/uncertain 等字段；
 * - 段级 speaker（Plan 6 T4）随词段传递（每个词段沿用原段的说话人标记）。
 */
export function splitDocToWords(doc: TranscriptDoc): TranscriptDoc {
  const segments: TranscriptSegment[] = []
  for (const segment of doc.segments) {
    if (segment.words.length === 0) {
      segments.push(segment)
      continue
    }
    for (const word of segment.words) {
      const next: TranscriptSegment = { text: word.text, start: word.start, end: word.end, words: [word] }
      if (segment.speaker !== undefined) next.speaker = segment.speaker
      segments.push(next)
    }
  }
  return { ...doc, segments }
}
