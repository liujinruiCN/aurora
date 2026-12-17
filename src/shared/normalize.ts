import type { TranscriptDoc } from './transcript'

/** 句末标点：命中即认为该段已完整，不再追加 */
const TERMINAL_PUNCTUATION = /[.!?。！？]/
/** 用于判定「CJK 结尾」——CJK 句号补全角 。，拉丁结尾补半角 . */
const CJK_TAIL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u

/**
 * 指纹归一化：NFKC（全角→半角）→ 小写 → 去标点与空白。
 * CJK 字符原样保留，不做转写。
 */
export function normalizeForFingerprint(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '')
}

/**
 * 文本指纹：对归一化文本执行注入的 sha256，使浏览器与 Node 共用同一逻辑。
 * 返回注入函数的结果（十六进制摘要或测试桩）。
 */
export function textFingerprint(text: string, sha256: (text: string) => Promise<string>): Promise<string> {
  return sha256(normalizeForFingerprint(text))
}

/**
 * 复制文档并标记低置信词：conf !== undefined 且 conf < threshold → 追加 `uncertain: true`。
 * 已有 uncertain 标记的保留（不清除）；原文档不被修改。
 */
export function markUncertain(doc: TranscriptDoc, threshold = 0.45): TranscriptDoc {
  return {
    ...doc,
    segments: doc.segments.map((segment) => ({
      ...segment,
      words: segment.words.map((word) =>
        word.conf !== undefined && word.conf < threshold ? { ...word, uncertain: true } : { ...word }
      )
    }))
  }
}

/** 把文本中第一个拉丁小写字母大写（前面可能是数字或 CJK） */
function capitalizeFirstLatin(text: string): string {
  const index = text.search(/[a-z]/)
  if (index === -1) return text
  return `${text.slice(0, index)}${text.charAt(index).toUpperCase()}${text.slice(index + 1)}`
}

/**
 * 单段文本补句末标点：
 * - 已以 [.!?。！？] 结尾 → 原样返回（整段不动，含大小写）；
 * - 空串/空白串 → 原样返回；
 * - 否则按末字符语言补 '.'（拉丁）或 '。'（CJK），capitalize 时再大写首个拉丁字母。
 * 补标点会丢弃段尾空白。
 */
function punctuateText(text: string, capitalize: boolean): string {
  const head = text.trimEnd()
  if (head.length === 0) return text
  if (TERMINAL_PUNCTUATION.test(head.slice(-1))) return text
  const body = capitalize ? capitalizeFirstLatin(head) : head
  return `${body}${CJK_TAIL.test(body) ? '。' : '.'}`
}

/**
 * 基础标点后处理（Ruling：已有标点不动，CJK 不补空格）：
 * - 段文本：首字母大写 + 段尾补句号；已有句末标点的段整段不动。
 * - words 非空且段文本被改动时，仅对最后一个词同步句末标点（不重构 words，不额外大写词内字母）。
 * 返回新文档，原文档不被修改。
 */
export function applyBasicPunctuation(doc: TranscriptDoc): TranscriptDoc {
  return {
    ...doc,
    segments: doc.segments.map((segment) => {
      const text = punctuateText(segment.text, true)
      const lastIndex = segment.words.length - 1
      const words = segment.words.map((word, index) =>
        index === lastIndex && text !== segment.text
          ? { ...word, text: punctuateText(word.text, false) }
          : { ...word }
      )
      return { ...segment, text, words }
    })
  }
}
