import type { TranscriptDoc } from './transcript'

/** 句末标点：命中即认为该段已完整，不再追加（但首字母大写仍然生效） */
const TERMINAL_PUNCTUATION = /[.!?。！？]/
/** 用于判定「CJK 结尾」——CJK 补全角 。；拉丁、韩文（Hangul）等其它结尾补半角 . */
const CJK_TAIL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u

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
 * 声明为 `async`：注入函数同步抛错时转为 rejected promise，调用方只需处理一种失败形态。
 */
export async function textFingerprint(text: string, sha256: (text: string) => Promise<string>): Promise<string> {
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

/** 把文本中第一个拉丁字母大写（前面可能是数字或 CJK；该字母已是大写则原样返回） */
function capitalizeFirstLatin(text: string): string {
  const index = text.search(/[A-Za-z]/)
  if (index === -1) return text
  const char = text.charAt(index)
  const upper = char.toUpperCase()
  return char === upper ? text : `${text.slice(0, index)}${upper}${text.slice(index + 1)}`
}

/** 段落文本的后处理结果，供 words 同步使用 */
interface SegmentEdit {
  /** 处理后的段文本 */
  text: string
  /** 是否追加了句末标点 */
  appended: boolean
  /** 是否因首字母大写而改动文本 */
  capitalized: boolean
}

/**
 * 单段文本后处理（Ruling Q11：首字母大写始终生效，标点仅在缺失时补）：
 * - 空串/空白串 → 原样返回；
 * - 始终大写首个拉丁字母（该字母已大写则不动）；
 * - 已有句末标点 → 不追加标点、不丢弃段尾空白；
 * - 否则按末字符语言补 '.'（拉丁/韩文）或 '。'（CJK），补标点会丢弃段尾空白。
 */
function punctuateSegmentText(text: string): SegmentEdit {
  const head = text.trimEnd()
  if (head.length === 0) return { text, appended: false, capitalized: false }
  if (TERMINAL_PUNCTUATION.test(head.slice(-1))) {
    const capitalizedText = capitalizeFirstLatin(text)
    return { text: capitalizedText, appended: false, capitalized: capitalizedText !== text }
  }
  const body = capitalizeFirstLatin(head)
  return {
    text: `${body}${CJK_TAIL.test(body) ? '。' : '.'}`,
    appended: true,
    capitalized: body !== head
  }
}

/** 对单个词同步：大写首个拉丁字母 / 追加句末标点（不重构词） */
function punctuateWordText(text: string, capitalize: boolean, appendPunctuation: boolean): string {
  const capitalized = capitalize ? capitalizeFirstLatin(text) : text
  if (!appendPunctuation) return capitalized
  const head = capitalized.trimEnd()
  if (head.length === 0 || TERMINAL_PUNCTUATION.test(head.slice(-1))) return capitalized
  return `${head}${CJK_TAIL.test(head) ? '。' : '.'}`
}

/**
 * 基础标点后处理（Ruling Q11：首字母大写始终生效，标点仅在缺失时补；CJK 不补空格）：
 * - 段文本：始终大写首个拉丁字母；无句末标点时按末字符语言补 '。'/'.'。
 * - words：大写改动段文本时同步首个受影响词；追加标点时同步最后一个词（不重构 words）。
 * 返回新文档，原文档不被修改。
 */
export function applyBasicPunctuation(doc: TranscriptDoc): TranscriptDoc {
  return {
    ...doc,
    segments: doc.segments.map((segment) => {
      const edit = punctuateSegmentText(segment.text)
      const lastIndex = segment.words.length - 1
      const firstAffectedIndex = edit.capitalized
        ? segment.words.findIndex((word) => /[a-z]/.test(word.text))
        : -1
      const words = segment.words.map((word, index) => {
        const capitalize = index === firstAffectedIndex
        const appendPunctuation = edit.appended && index === lastIndex
        return capitalize || appendPunctuation
          ? { ...word, text: punctuateWordText(word.text, capitalize, appendPunctuation) }
          : { ...word }
      })
      return { ...segment, text: edit.text, words }
    })
  }
}

/** 全角 ASCII（U+FF01–U+FF5E）→ 半角；表意空格 U+3000 与 NBSP 归一为普通空格 */
function toHalfWidthSpaces(text: string): string {
  let out = ''
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0
    if (cp === 0x3000 || cp === 0x00a0) {
      out += ' '
    } else if (cp >= 0xff01 && cp <= 0xff5e) {
      out += String.fromCodePoint(cp - 0xfee0)
    } else {
      out += char
    }
  }
  return out
}

/**
 * 文本规范化（RecognitionOptions.normalizeText，Ruling Q16）：
 * 段落文本 → 全角 ASCII 折半、NBSP/表意空格转普通空格、连续空格折叠为单个、去首尾空白；
 * 换行保留（SRT 多行段不并为一行）。**仅处理段文本**，不做指纹式去标点小写；
 * words 保持原样（词级显示由提词器自行处理）。
 * 返回新文档，原文档不被修改。
 */
export function normalizeDisplayText(doc: TranscriptDoc): TranscriptDoc {
  return {
    ...doc,
    segments: doc.segments.map((segment) => ({
      ...segment,
      text: toHalfWidthSpaces(segment.text).replace(/[ \t]+/g, ' ').trim()
    }))
  }
}
