import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLibraryService,
  type MaterialCategory,
  type RegisterResultInput
} from '../src/main/services/library'
import {
  ALL_MATERIAL_CATEGORIES,
  MATERIAL_CATEGORIES,
  normalizeCategory
} from '../src/shared/library'
import type { TranscriptDoc } from '../src/shared/transcript'

// 透传真实实现，仅包装 readFile 以便统计索引读取次数（冷启动并发去重断言）
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile) }
})

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'aurora-library-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const docA: TranscriptDoc = {
  version: 1,
  language: 'en',
  segments: [
    {
      text: 'Hello world.',
      start: 0,
      end: 1.5,
      words: [
        { text: 'Hello', start: 0, end: 0.8 },
        { text: 'world.', start: 0.8, end: 1.5 }
      ]
    },
    { text: 'Second line.', start: 1.5, end: 3, words: [] }
  ]
}

/** 注入确定性依赖：指纹 = 归一化文本长度（同文同长 → 同指纹）；id 递增 rec-1/rec-2… */
function setup(): ReturnType<typeof createLibraryService> {
  let n = 0
  return createLibraryService(dir, {
    sha256: async (text) => `fp${text.length}`,
    idGen: () => `rec-${++n}`
  })
}

function input(overrides: Partial<RegisterResultInput> = {}): RegisterResultInput {
  return {
    sourcePath: join(dir, 'lesson.mp3'),
    sourceType: 'audio',
    mediaHash: 'media-hash-1',
    doc: docA,
    engine: 'whisper-base',
    language: 'en',
    durationMs: 3000,
    titleHint: 'Lesson One',
    ...overrides
  }
}

describe('LibraryService', () => {
  it('首次注册创建新材料并落盘记录', async () => {
    const svc = setup()
    const result = await svc.registerResult(input())
    expect(result.isNewMaterial).toBe(true)
    expect(result.record).toMatchObject({
      id: 'rec-1',
      materialId: result.record.fingerprint,
      sourcePath: join(dir, 'lesson.mp3'),
      sourceType: 'audio',
      mediaHash: 'media-hash-1',
      engine: 'whisper-base',
      language: 'en',
      durationMs: 3000,
      transcriptId: 'rec-1',
      status: 'ready',
      title: 'Lesson One'
    })
    // words 2 个 + 无词段落回退按空白分词 2 个
    expect(result.record.wordCount).toBe(4)
    expect(result.material).toEqual({
      id: result.record.fingerprint,
      category: 'other',
      title: 'Lesson One',
      activeRecordId: 'rec-1'
    })
    expect(await svc.listMaterials()).toHaveLength(1)
    expect(await svc.listRecords()).toHaveLength(1)
    const raw = JSON.parse(await readFile(join(dir, 'records', 'index.json'), 'utf8'))
    expect(raw.records).toHaveLength(1)
    expect(raw.materials).toHaveLength(1)
  })

  it('转写文件落盘且 getTranscript 可回读；未知记录返回 null', async () => {
    const svc = setup()
    const { record } = await svc.registerResult(input())
    await access(join(dir, 'records', 'transcripts', `${record.id}.json`))
    expect(await svc.getTranscript(record.id)).toEqual(docA)
    expect(await svc.getTranscript('missing')).toBeNull()
  })

  it('同文本二次注册复用材料：isNewMaterial=false、记录+1、active 指向新记录', async () => {
    const svc = setup()
    const first = await svc.registerResult(input())
    const second = await svc.registerResult(
      input({ sourcePath: join(dir, 'lesson-copy.mp3'), mediaHash: 'media-hash-2', titleHint: 'Lesson Copy' })
    )
    expect(second.isNewMaterial).toBe(false)
    expect(second.record.id).toBe('rec-2')
    expect(second.record.fingerprint).toBe(first.record.fingerprint)
    expect(second.material.id).toBe(first.material.id)
    // 去重沿用首次材料标题
    expect(second.material.title).toBe('Lesson One')
    expect(second.material.activeRecordId).toBe('rec-2')
    expect(await svc.listRecords()).toHaveLength(2)
    expect(await svc.listMaterials()).toHaveLength(1)
  })

  it('损坏 index 回退空且下次写入前不改写原文件', async () => {
    await mkdir(join(dir, 'records'), { recursive: true })
    const corrupt = '{not-json'
    await writeFile(join(dir, 'records', 'index.json'), corrupt, 'utf8')
    const svc = setup()
    expect(await svc.listMaterials()).toEqual([])
    expect(await svc.listRecords()).toEqual([])
    expect(await readFile(join(dir, 'records', 'index.json'), 'utf8')).toBe(corrupt)
    await svc.registerResult(input())
    const raw = JSON.parse(await readFile(join(dir, 'records', 'index.json'), 'utf8'))
    expect(raw.records).toHaveLength(1)
  })

  it('index.json 不可读（目录）时 listRecords 拒绝，而非回退空索引', async () => {
    // 目录在 Windows 上触发 EISDIR（非 ENOENT），属于必须上抛的 fs 错误
    await mkdir(join(dir, 'records', 'index.json'), { recursive: true })
    const svc = setup()
    await expect(svc.listRecords()).rejects.toThrow()
    // 失败的加载不缓存：后续调用重试并再次暴露同一 I/O 错误
    await expect(svc.listMaterials()).rejects.toThrow()
  })

  it('冷启动并发共享单次索引加载，注册与列表结果一致', async () => {
    const svc = setup()
    const mockedReadFile = vi.mocked(readFile)
    mockedReadFile.mockClear()
    const [listed, materials, registered] = await Promise.all([
      svc.listRecords(),
      svc.listMaterials(),
      svc.registerResult(input())
    ])
    const indexReads = mockedReadFile.mock.calls.filter(
      ([path]) => String(path) === join(dir, 'records', 'index.json')
    )
    expect(indexReads).toHaveLength(1)
    expect(listed).toEqual([])
    expect(materials).toEqual([])
    expect(registered.isNewMaterial).toBe(true)
    // 并发注册后最终索引只有一个一致版本
    expect((await svc.listRecords()).map((record) => record.id)).toEqual(['rec-1'])
    const raw = JSON.parse(await readFile(join(dir, 'records', 'index.json'), 'utf8'))
    expect(raw.records).toHaveLength(1)
    expect(raw.materials).toHaveLength(1)
  })

  it('setCategory 拒绝非法分类枚举', async () => {
    const svc = setup()
    const { material } = await svc.registerResult(input())
    await expect(
      svc.setCategory(material.id, 'bogus' as MaterialCategory)
    ).rejects.toThrow('invalid category')
    // 非法值不落盘
    expect((await svc.listMaterials())[0]!.category).toBe('other')
  })

  it('setCategory 写入新枚举并可被新实例读取', async () => {
    const svc = setup()
    const { material } = await svc.registerResult(input())
    const updated = await svc.setCategory(material.id, 'lesson-3')
    expect(updated.category).toBe('lesson-3')
    const svc2 = createLibraryService(dir, { sha256: async (text) => `fp${text.length}` })
    expect((await svc2.listMaterials())[0]!.category).toBe('lesson-3')
    await expect(svc.setCategory('missing', 'pre-house')).rejects.toThrow()
  })

  it('setCategory 接受旧值但归一化写入：lesson → other，pre → pre-intro', async () => {
    const svc = setup()
    const { material } = await svc.registerResult(input())
    const asOther = await svc.setCategory(material.id, 'lesson')
    expect(asOther.category).toBe('other')
    const asPre = await svc.setCategory(material.id, 'pre')
    expect(asPre.category).toBe('pre-intro')
    // 落盘与重读都是新枚举（旧值不会被新写入使用）
    const svc2 = createLibraryService(dir, { sha256: async (text) => `fp${text.length}` })
    expect((await svc2.listMaterials())[0]!.category).toBe('pre-intro')
  })

  it('读取旧索引时映射分类（lesson → other、pre → pre-intro），未知分类丢弃', async () => {
    await mkdir(join(dir, 'records'), { recursive: true })
    await writeFile(
      join(dir, 'records', 'index.json'),
      JSON.stringify({
        version: 1,
        materials: [
          { id: 'm1', category: 'lesson', title: 'old lesson', activeRecordId: 'r1' },
          { id: 'm2', category: 'pre', title: 'old pre', activeRecordId: 'r2' },
          { id: 'm3', category: 'lesson-4', title: 'new lesson', activeRecordId: 'r3' },
          { id: 'm4', category: 'bogus', title: 'invalid', activeRecordId: 'r4' }
        ],
        records: []
      }),
      'utf8'
    )
    const svc = setup()
    const materials = await svc.listMaterials()
    expect(materials.map((material) => [material.id, material.category])).toEqual([
      ['m1', 'other'],
      ['m2', 'pre-intro'],
      ['m3', 'lesson-4']
    ])
  })

  it('relinkActive 把活动记录切回旧记录；未知记录报错', async () => {
    const svc = setup()
    const first = await svc.registerResult(input())
    await svc.registerResult(input())
    const relinked = await svc.relinkActive(first.material.id, 'rec-1')
    expect(relinked.activeRecordId).toBe('rec-1')
    await expect(svc.relinkActive(first.material.id, 'missing')).rejects.toThrow()
  })

  it('removeRecord 仅删索引并保留 transcripts，active 重指向剩余最新记录', async () => {
    const svc = setup()
    await svc.registerResult(input())
    const second = await svc.registerResult(input())
    await svc.removeRecord(second.record.id)
    expect((await svc.listRecords()).map((r) => r.id)).toEqual(['rec-1'])
    // transcripts 文件保留（Plan 4 清理策略）
    await access(join(dir, 'records', 'transcripts', 'rec-2.json'))
    expect((await svc.listMaterials())[0]!.activeRecordId).toBe('rec-1')
    await svc.removeRecord('rec-1')
    expect(await svc.listRecords()).toEqual([])
  })

  it('registerResult 持久化 outputs（绝对路径）并可被新实例读取', async () => {
    const svc = setup()
    const exportsDir = join(dir, 'exports')
    const outTxt = join(exportsDir, 'lesson.txt')
    const outJson = join(exportsDir, 'lesson.json')
    await mkdir(exportsDir, { recursive: true })
    await writeFile(outTxt, 'txt', 'utf8')
    await writeFile(outJson, '{}', 'utf8')
    const result = await svc.registerResult(input({ outputs: [outTxt, outJson] }))
    expect(result.record.outputs).toEqual([outTxt, outJson])
    const raw = JSON.parse(await readFile(join(dir, 'records', 'index.json'), 'utf8'))
    expect(raw.records[0].outputs).toEqual([outTxt, outJson])
    // 新实例冷读索引：outputs 通过记录形状校验保留（不被过滤）
    const svc2 = createLibraryService(dir, { sha256: async (text) => `fp${text.length}` })
    expect((await svc2.listRecords())[0]!.outputs).toEqual([outTxt, outJson])
    expect((await svc2.listRecords())[0]!.id).toBe(result.record.id)
  })

  it('removeRecord 默认（无 deleteFiles）：索引移除但保留 transcripts 与 outputs，removedFiles=0', async () => {
    const svc = setup()
    const outTxt = join(dir, 'exports', 'lesson.txt')
    await mkdir(join(dir, 'exports'), { recursive: true })
    await writeFile(outTxt, 'txt', 'utf8')
    const { record } = await svc.registerResult(input({ outputs: [outTxt] }))
    await expect(svc.removeRecord(record.id)).resolves.toEqual({ removedFiles: 0 })
    await expect(svc.removeRecord(record.id, { deleteFiles: false })).resolves.toEqual({
      removedFiles: 0
    })
    await access(join(dir, 'records', 'transcripts', `${record.id}.json`))
    await access(outTxt)
    expect(await svc.listRecords()).toEqual([])
    // 幂等：未知 id 同样成功且不发生删除
    await expect(svc.removeRecord('missing', { deleteFiles: true })).resolves.toEqual({
      removedFiles: 0
    })
  })

  it('removeRecord deleteFiles=true：删除 outputs 与 transcripts，removedFiles 含两者', async () => {
    const svc = setup()
    const exportsDir = join(dir, 'exports')
    const outTxt = join(exportsDir, 'lesson.txt')
    const outSrt = join(exportsDir, 'lesson.srt')
    await mkdir(exportsDir, { recursive: true })
    await writeFile(outTxt, 'txt', 'utf8')
    await writeFile(outSrt, 'srt', 'utf8')
    const { record } = await svc.registerResult(input({ outputs: [outTxt, outSrt] }))
    await expect(svc.removeRecord(record.id, { deleteFiles: true })).resolves.toEqual({
      removedFiles: 3
    })
    await expect(access(outTxt)).rejects.toThrow()
    await expect(access(outSrt)).rejects.toThrow()
    await expect(access(join(dir, 'records', 'transcripts', `${record.id}.json`))).rejects.toThrow()
    expect(await svc.listRecords()).toEqual([])
  })

  it('removeRecord deleteFiles=true：缺失的 output/transcript 文件容忍，只计实际删除数', async () => {
    const svc = setup()
    const existing = join(dir, 'exports', 'lesson.txt')
    await mkdir(join(dir, 'exports'), { recursive: true })
    await writeFile(existing, 'txt', 'utf8')
    const { record } = await svc.registerResult(
      input({ outputs: [existing, join(dir, 'exports', 'gone.srt')] })
    )
    // 先删掉 transcript，模拟文件已被手动清理
    await rm(join(dir, 'records', 'transcripts', `${record.id}.json`), { force: true })
    await expect(svc.removeRecord(record.id, { deleteFiles: true })).resolves.toEqual({
      removedFiles: 1
    })
    await expect(access(existing)).rejects.toThrow()
  })

  it('removeRecord deleteFiles=true：旧记录无 outputs 字段时仅删 transcript（兼容）', async () => {
    const svc = setup()
    const { record } = await svc.registerResult(input())
    expect(record.outputs).toBeUndefined()
    await expect(svc.removeRecord(record.id, { deleteFiles: true })).resolves.toEqual({
      removedFiles: 1
    })
    await expect(access(join(dir, 'records', 'transcripts', `${record.id}.json`))).rejects.toThrow()
  })

  it('updateTranscript 覆盖转写并更新词数', async () => {
    const svc = setup()
    const { record } = await svc.registerResult(input())
    const nextDoc: TranscriptDoc = {
      version: 1,
      segments: [
        {
          text: 'Only one segment.',
          start: 0,
          end: 2,
          words: [
            { text: 'Only', start: 0, end: 0.5 },
            { text: 'one', start: 0.5, end: 1 },
            { text: 'segment.', start: 1, end: 2 }
          ]
        }
      ]
    }
    const updated = await svc.updateTranscript(record.id, nextDoc)
    expect(updated.wordCount).toBe(3)
    expect(await svc.getTranscript(record.id)).toEqual(nextDoc)
    await expect(svc.updateTranscript('missing', nextDoc)).rejects.toThrow()
  })
})

describe('MaterialCategory 枚举与 normalizeCategory', () => {
  it('新写入枚举 = 10 课文 + 4 pre + other（顺序即 UI 选项序）', () => {
    expect(MATERIAL_CATEGORIES).toHaveLength(15)
    expect(MATERIAL_CATEGORIES[0]).toBe('lesson-1')
    expect(MATERIAL_CATEGORIES[9]).toBe('lesson-10')
    expect(MATERIAL_CATEGORIES.slice(10, 14)).toEqual([
      'pre-intro',
      'pre-childhood',
      'pre-traffic',
      'pre-house'
    ])
    expect(MATERIAL_CATEGORIES[14]).toBe('other')
  })

  it('读取允许集合额外包含旧值 lesson / pre（只读兼容）', () => {
    expect(ALL_MATERIAL_CATEGORIES).toContain('lesson')
    expect(ALL_MATERIAL_CATEGORIES).toContain('pre')
    expect(ALL_MATERIAL_CATEGORIES).toHaveLength(17)
  })

  it('normalizeCategory：旧值映射 lesson → other、pre → pre-intro', () => {
    expect(normalizeCategory('lesson')).toBe('other')
    expect(normalizeCategory('pre')).toBe('pre-intro')
  })

  it('normalizeCategory：新枚举原样返回，未知值回退 other', () => {
    for (const category of MATERIAL_CATEGORIES) {
      expect(normalizeCategory(category)).toBe(category)
    }
    expect(normalizeCategory('bogus')).toBe('other')
    expect(normalizeCategory('')).toBe('other')
  })
})
