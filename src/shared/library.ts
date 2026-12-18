import type { TranscriptDoc } from './transcript'

/** 课文分类（10 篇，抽题池） */
export const LESSON_CATEGORIES = [
  'lesson-1',
  'lesson-2',
  'lesson-3',
  'lesson-4',
  'lesson-5',
  'lesson-6',
  'lesson-7',
  'lesson-8',
  'lesson-9',
  'lesson-10'
] as const

/** Pre 分类（4 篇：自我介绍 / 童年 / 交通 / 理想房屋，抽题池） */
export const PRE_CATEGORIES = [
  'pre-intro',
  'pre-childhood',
  'pre-traffic',
  'pre-house'
] as const

/** 只读兼容旧值（Plan 3 数据）：读取合法、新写入不得使用 */
export type LegacyMaterialCategory = 'lesson' | 'pre'

/** 材料分类（记录页手动标注）；旧值 'lesson' / 'pre' 保留为只读兼容 */
export type MaterialCategory =
  | (typeof LESSON_CATEGORIES)[number]
  | (typeof PRE_CATEGORIES)[number]
  | 'other'
  | LegacyMaterialCategory

/** 新写入允许的分类枚举（记录页下拉选项；不含旧值） */
export const MATERIAL_CATEGORIES: readonly MaterialCategory[] = [
  ...LESSON_CATEGORIES,
  ...PRE_CATEGORIES,
  'other'
]

/** 读取 / IPC 校验允许集合：新枚举 + 旧值（旧值经 normalizeCategory 归一化） */
export const ALL_MATERIAL_CATEGORIES: readonly MaterialCategory[] = [
  ...MATERIAL_CATEGORIES,
  'lesson',
  'pre'
]

/**
 * 分类归一化（Ruling R6）：旧值映射 lesson → other、pre → pre-intro；
 * 新枚举原样返回；未知值回退 other（绝不抛错）。
 */
export function normalizeCategory(raw: string): MaterialCategory {
  if (raw === 'lesson') return 'other'
  if (raw === 'pre') return 'pre-intro'
  return (MATERIAL_CATEGORIES as readonly string[]).includes(raw)
    ? (raw as MaterialCategory)
    : 'other'
}

/** 识别来源类型；Plan 4 可扩展（如 pdf） */
export type SourceType = 'audio' | 'video' | 'image' | 'text' | 'tts'

/** 记录状态；当前仅 ready，Plan 4 清理策略可能扩展 */
export type RecordStatus = 'ready'

/**
 * 识别记录（一次入库的转写结果）。
 * 形状与 LibraryService 的 index.json 一致，由 T4 `services/library` 复用并在 IPC 事件中透出。
 */
export interface RecordEntry {
  id: string
  materialId: string
  createdAt: string
  sourcePath: string
  sourceType: SourceType
  mediaHash: string
  fingerprint: string
  engine: string
  language: string
  durationMs: number
  wordCount: number
  transcriptId: string
  status: RecordStatus
  title: string
  /**
   * 本次识别写出的导出文件绝对路径（Plan 6 T5 / issue #2）。
   * 旧索引记录无此字段（兼容读取）；删除记录时可选择连带清理这些文件与转写正文。
   */
  outputs?: string[]
}

/** 材料（按文本指纹去重；activeRecordId 指向当前活动记录） */
export interface MaterialEntry {
  /** 材料 id = 文本指纹 */
  id: string
  category: MaterialCategory
  title: string
  activeRecordId: string
}

/** 登记一次识别结果（正文经指纹去重落库） */
export interface RegisterResultInput {
  sourcePath: string
  sourceType: SourceType
  /** 媒体文件哈希（由调用方计算；纯文本/TTS 可为空串） */
  mediaHash: string
  doc: TranscriptDoc
  engine: string
  language: string
  durationMs: number
  /** 标题提示；缺省回退源文件名（去扩展名） */
  titleHint?: string
  /** 导出文件绝对路径（写出结果，持久化到索引记录）；空数组视为无 */
  outputs?: string[]
}

export interface RegisterResult {
  record: RecordEntry
  material: MaterialEntry
  isNewMaterial: boolean
}

/** 记录页一次加载的材料+记录快照（`library:list` 单次返回，渲染进程本地分组） */
export interface LibrarySnapshot {
  records: RecordEntry[]
  materials: MaterialEntry[]
}

