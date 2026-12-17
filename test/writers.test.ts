import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeOutputs } from '../src/main/services/writers'
import { parseSrt } from '../src/shared/transcript/parse-srt'
import type { TranscriptDoc } from '../src/shared/transcript'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'aurora-writers-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

/** 含 CSV 特殊字符（逗号/引号/换行）的文档，用于覆盖转义路径 */
const doc: TranscriptDoc = {
  version: 1,
  language: 'en',
  segments: [
    { text: 'Hello, "world"\nnext', start: 1, end: 3.5, words: [] },
    { text: 'Second line.', start: 3.5, end: 65, words: [] }
  ]
}

const ALL_FORMATS = ['txt', 'md', 'srt', 'vtt', 'json', 'csv'] as const

describe('writeOutputs', () => {
  it('六种格式全部写出并返回绝对路径（目录递归创建）', async () => {
    const target = join(dir, 'nested', 'deeper')
    const paths = await writeOutputs(target, 'lesson', doc, [...ALL_FORMATS])
    expect(paths).toHaveLength(6)
    await Promise.all(paths.map((path) => access(path)))
    paths.forEach((path, index) => {
      expect(isAbsolute(path)).toBe(true)
      expect(path).toBe(join(target, `lesson.${ALL_FORMATS[index]}`))
    })
  })

  it('txt 为段行、空行分隔', async () => {
    const [txt] = await writeOutputs(dir, 'doc', doc, ['txt'])
    expect(await readFile(txt!, 'utf8')).toBe('Hello, "world"\nnext\n\nSecond line.\n')
  })

  it('md 段头含段号与时间，正文随其后', async () => {
    const [md] = await writeOutputs(dir, 'doc', doc, ['md'])
    expect(await readFile(md!, 'utf8')).toBe(
      '**#1 [00:00:01–00:00:04]**\nHello, "world"\nnext\n\n**#2 [00:00:04–00:01:05]**\nSecond line.\n'
    )
  })

  it('csv 带表头并对逗号/引号/换行转义', async () => {
    const [csv] = await writeOutputs(dir, 'doc', doc, ['csv'])
    expect(await readFile(csv!, 'utf8')).toBe(
      'segment_start_sec,segment_end_sec,text\n' +
        '1,3.5,"Hello, ""world""\nnext"\n' +
        '3.5,65,Second line.\n'
    )
  })

  it('srt 可被 parseSrt 回读（多行文本保留）', async () => {
    const [srt] = await writeOutputs(dir, 'doc', doc, ['srt'])
    const back = parseSrt(await readFile(srt!, 'utf8'))
    expect(back.segments).toHaveLength(2)
    expect(back.segments[0]!.text).toBe('Hello, "world"\nnext')
    expect(back.segments[0]!.start).toBe(1)
    expect(back.segments[0]!.end).toBe(3.5)
    expect(back.segments[1]!.text).toBe('Second line.')
  })

  it('vtt 带 WEBVTT 头、json 为 version 1 文档', async () => {
    const [vtt, json] = await writeOutputs(dir, 'doc', doc, ['vtt', 'json'])
    expect((await readFile(vtt!, 'utf8')).startsWith('WEBVTT')).toBe(true)
    const parsed = JSON.parse(await readFile(json!, 'utf8'))
    expect(parsed.version).toBe(1)
    expect(parsed.segments).toHaveLength(2)
  })
})
