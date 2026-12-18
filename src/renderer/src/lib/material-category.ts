import type { TFunction } from 'i18next'
import { LESSON_CATEGORIES, PRE_CATEGORIES } from '@shared/library'
import type { MaterialCategory } from '@shared/library'

/**
 * 材料分类展示（记录页与分类管理共用，Plan 4 T2 / Plan 6 T8）：
 * - 下拉/分类栏文案：课文 N / Pre · 主题 / 未分类（复用 records.category* 键）；
 * - 分类管理左栏顺序：未分类（其他）优先，随后课文 1..10、Pre 按现有顺序。
 */

const PRE_LABEL_KEYS = {
  'pre-intro': 'records.categoryPreIntro',
  'pre-childhood': 'records.categoryPreChildhood',
  'pre-traffic': 'records.categoryPreTraffic',
  'pre-house': 'records.categoryPreHouse'
} as const

/**
 * 分类文案（入参是新写入枚举；旧值在渲染前已由 normalizeCategory 映射）。
 */
export function categoryLabel(t: TFunction, category: string): string {
  if (category === 'other') return t('records.categoryOther')
  if (category.startsWith('lesson-')) {
    return t('records.categoryLessonN', { n: category.slice('lesson-'.length) })
  }
  const key = PRE_LABEL_KEYS[category as keyof typeof PRE_LABEL_KEYS]
  return key ? t(key) : t('records.categoryOther')
}

/** 分类管理分类栏顺序：未分类在前，其余按既有枚举顺序（课文 1..10 → Pre×4） */
export const COLLECTION_CATEGORIES: readonly MaterialCategory[] = [
  'other',
  ...LESSON_CATEGORIES,
  ...PRE_CATEGORIES
]
