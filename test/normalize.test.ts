import { describe, expect, it } from 'vitest'
import type { TranscriptDoc, TranscriptSegment, TranscriptWord } from '../src/shared/transcript'
import {
  applyBasicPunctuation,
  markUncertain,
  normalizeDisplayText,
  normalizeForFingerprint,
  textFingerprint
} from '../src/shared/normalize'

/** 测试用 sha256 桩：直接暴露它收到的字符串，便于断言「指纹 = hash(规范化文本)」 */
const stubSha = async (text: string): Promise<string> => `hash:${text}`

function word(text: string, start: number, conf?: number): TranscriptWord {
  return conf === undefined ? { text, start, end: start + 0.5 } : { text, start, end: start + 0.5, conf }
}

function segment(text: string, words: TranscriptWord[] = []): TranscriptSegment {
  const start = words[0]?.start ?? 0
  const end = words.length > 0 ? words[words.length - 1]!.end : start + 1
  return { text, start, end, words }
}

function doc(...segments: TranscriptSegment[]): TranscriptDoc {
  return { version: 1, language: 'en', segments }
}

describe('normalizeForFingerprint', () => {
  it('小写并去除标点与空白', () => {
    expect(normalizeForFingerprint('Hello,  World!')).toBe('helloworld')
  })

  it('全角变体经 NFKC 归一后相等', () => {
    expect(normalizeForFingerprint('Ｈｅｌｌｏ，　Ｗｏｒｌｄ！')).toBe('helloworld')
  })

  it('保留 CJK 字符，仅去标点空白', () => {
    expect(normalizeForFingerprint('你好， 世界！')).toBe('你好世界')
  })

  it('去除换行、制表等空白', () => {
    expect(normalizeForFingerprint('foo\nbar\t baz')).toBe('foobarbaz')
  })

  it('非 ASCII 字母同样小写', () => {
    expect(normalizeForFingerprint('ÄÖÜ ß')).toBe('äöüß')
  })
})

describe('textFingerprint', () => {
  it('不同书写形式得到同一指纹', async () => {
    const a = await textFingerprint('Hello,  World!', stubSha)
    const b = await textFingerprint('hello world', stubSha)
    expect(a).toBe(b)
  })

  it('指纹 = 注入 hash(规范化文本)', async () => {
    expect(await textFingerprint('Hello, World!', stubSha)).toBe('hash:helloworld')
  })

  it('全角与半角文本指纹一致', async () => {
    expect(await textFingerprint('Ｈｅｌｌｏ，Ｗｏｒｌｄ！', stubSha)).toBe(
      await textFingerprint('Hello, World!', stubSha)
    )
  })

  it('注入的 hash 同步抛错 → 返回 rejected promise（不同步 throw）', async () => {
    const throwingSha = (): Promise<string> => {
      throw new Error('hash failed')
    }
    const pending = textFingerprint('hello', throwingSha)
    await expect(pending).rejects.toThrow('hash failed')
  })
})

describe('markUncertain', () => {
  const makeDoc = (): TranscriptDoc =>
    doc(
      segment(
        'low high none',
        [
          word('low', 0, 0.3),
          word('high', 0.5, 0.9),
          word('none', 1)
        ]
      )
    )

  it('conf 已定义且低于阈值 → uncertain: true；其余不动', () => {
    const result = markUncertain(makeDoc())
    const words = result.segments[0]!.words
    expect(words[0]).toMatchObject({ text: 'low', uncertain: true })
    expect(words[1]!.uncertain).toBeUndefined()
    expect(words[2]!.uncertain).toBeUndefined()
  })

  it('conf 恰等于阈值不标记（严格小于）', () => {
    const result = markUncertain(doc(segment('edge', [word('edge', 0, 0.45)])))
    expect(result.segments[0]!.words[0]!.uncertain).toBeUndefined()
  })

  it('conf 为 0 也按低置信标记（不能漏 falsy 判断）', () => {
    const result = markUncertain(doc(segment('zero', [word('zero', 0, 0)])))
    expect(result.segments[0]!.words[0]!.uncertain).toBe(true)
  })

  it('已有 uncertain 标记保留，不清除', () => {
    const kept: TranscriptWord = { text: 'kept', start: 0, end: 0.5, conf: 0.9, uncertain: true }
    const result = markUncertain(doc(segment('kept', [kept])))
    expect(result.segments[0]!.words[0]!.uncertain).toBe(true)
  })

  it('支持自定义阈值', () => {
    const input = doc(segment('mid', [word('mid', 0, 0.4)]))
    expect(markUncertain(input, 0.3).segments[0]!.words[0]!.uncertain).toBeUndefined()
    expect(markUncertain(input, 0.5).segments[0]!.words[0]!.uncertain).toBe(true)
  })

  it('不修改原文档', () => {
    const input = makeDoc()
    const snapshot = structuredClone(input)
    expect(markUncertain(input).segments[0]!.words[0]!.uncertain).toBe(true)
    expect(input).toEqual(snapshot)
  })
})

describe('normalizeDisplayText', () => {
  it('全角 ASCII 折半、NBSP/表意空格归一、连续空格折叠，保留换行', () => {
    const result = normalizeDisplayText(
      doc(segment('Ｈｅｌｌｏ，　Ｗｏｒｌｄ！'), segment('a\u00a0\u00a0b   c\nnext  line'))
    )
    expect(result.segments.map((s) => s.text)).toEqual([
      'Hello, World!',
      'a b c\nnext line'
    ])
    // 原文档不被修改
    const input = doc(segment('ｘ'))
    const snapshot = structuredClone(input)
    normalizeDisplayText(input)
    expect(input).toEqual(snapshot)
  })
})

describe('applyBasicPunctuation', () => {
  it('无句末标点 → 补句点并大写首个拉丁字母', () => {
    const result = applyBasicPunctuation(doc(segment('hello world')))
    expect(result.segments[0]!.text).toBe('Hello world.')
  })

  it('数字开头的段同样大写首个拉丁字母', () => {
    const result = applyBasicPunctuation(doc(segment('version 2 is ready')))
    expect(result.segments[0]!.text).toBe('Version 2 is ready.')
  })

  it('已有句末标点 → 不再追加标点，但首字母大写始终生效（? ! . 。 ！ ？）', () => {
    const input = doc(
      segment('what is this?'),
      segment('Done.'),
      segment('wow!'),
      segment('结束。'),
      segment('真的吗？'),
      segment('太好了！')
    )
    expect(applyBasicPunctuation(input).segments.map((s) => s.text)).toEqual([
      'What is this?',
      'Done.',
      'Wow!',
      '结束。',
      '真的吗？',
      '太好了！'
    ])
  })

  it('Q11：无标点段大写并补点，有标点段只大写不补点', () => {
    const result = applyBasicPunctuation(doc(segment('hello world'), segment('what is this?')))
    expect(result.segments.map((s) => s.text)).toEqual(['Hello world.', 'What is this?'])
  })

  it('韩文（Hangul）结尾补半角句点，不被当作 CJK', () => {
    const result = applyBasicPunctuation(doc(segment('안녕하세요')))
    expect(result.segments[0]!.text).toBe('안녕하세요.')
  })

  it('中文段尾补全角句号（不补空格）', () => {
    const result = applyBasicPunctuation(doc(segment('你好世界')))
    expect(result.segments[0]!.text).toBe('你好世界。')
  })

  it('中英混合：首字母大写 + 末字符为 CJK 时补 。', () => {
    const result = applyBasicPunctuation(doc(segment('hello 世界')))
    expect(result.segments[0]!.text).toBe('Hello 世界。')
  })

  it('末字符为拉丁时补 .（首拉丁字母位于 CJK 之后也大写）', () => {
    const result = applyBasicPunctuation(doc(segment('中文 says hello')))
    expect(result.segments[0]!.text).toBe('中文 Says hello.')
  })

  it('补标点时同步最后一个词、大写时同步首个受影响词，不重构 words', () => {
    const input = doc(segment('hello world', [word('hello', 0), word('world', 0.5)]))
    const result = applyBasicPunctuation(input)
    expect(result.segments[0]!.text).toBe('Hello world.')
    expect(result.segments[0]!.words.map((w) => w.text)).toEqual(['Hello', 'world.'])
  })

  it('段已带句末标点时只大写首个受影响词，不追加标点', () => {
    const input = doc(segment('what is this?', [word('what', 0), word('this', 0.5)]))
    const result = applyBasicPunctuation(input)
    expect(result.segments[0]!.text).toBe('What is this?')
    expect(result.segments[0]!.words.map((w) => w.text)).toEqual(['What', 'this'])
  })

  it('空白段与空文本段不动', () => {
    const input = doc(segment(''), segment('   '))
    expect(applyBasicPunctuation(input).segments.map((s) => s.text)).toEqual(['', '   '])
  })

  it('多段各自独立处理', () => {
    const result = applyBasicPunctuation(doc(segment('first one'), segment('second one?'), segment('第三段')))
    expect(result.segments.map((s) => s.text)).toEqual(['First one.', 'Second one?', '第三段。'])
  })

  it('幂等：再次应用不再变化', () => {
    const once = applyBasicPunctuation(doc(segment('hello world'), segment('你好世界')))
    const twice = applyBasicPunctuation(once)
    expect(twice).toEqual(once)
  })

  it('不修改原文档', () => {
    const input = doc(segment('hello world', [word('hello', 0), word('world', 0.5)]))
    const snapshot = structuredClone(input)
    applyBasicPunctuation(input)
    expect(input).toEqual(snapshot)
  })
})
