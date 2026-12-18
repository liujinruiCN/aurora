import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Star } from '@phosphor-icons/react'
import { normalizeCategory } from '@shared/library'
import type { MaterialCategory, MaterialEntry, RecordEntry } from '@shared/library'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { cn } from '../lib/cn'
import { COLLECTION_CATEGORIES, categoryLabel } from '../lib/material-category'
import { formatCreatedAt, useRecordsStore } from '../state/records'
import { useToastStore } from '../state/toast'

/**
 * 收藏夹式分类管理（Plan 6 T8 / issue #7）：
 * - 左栏：全部材料 + 15 个分类（未分类优先，旧值经 normalizeCategory 归一化）及材料计数；
 * - 右侧：多选材料卡片网格（封面占位 16:9 渐变 + 星形 + 首字），顶部「已选 n 项 → 目标分类 → 应用」；
 * - 应用 = 去重后的材料逐个 setCategory（store.moveMaterials：乐观更新 + 整表重载）+ toast。
 * 选择状态跨分类筛选保留（隐藏卡片仍计入「已选 n 项」），应用完成后清空。
 */

export interface MaterialCardModel {
  material: MaterialEntry
  /** 归一化后的分类（旧值 lesson/pre 在读取端映射，R6） */
  category: MaterialCategory
  /** 该材料的记录数（同文重录合并为一张卡片） */
  recordCount: number
  /** 该材料最近一条记录时间（ISO）；无记录为 null */
  latestAt: string | null
}

/** 材料卡片模型：records 按 materialId 聚合计数与最近时间，按最近时间倒序（无记录置底） */
export function buildMaterialCards(
  materials: readonly MaterialEntry[],
  records: readonly RecordEntry[]
): MaterialCardModel[] {
  const aggregate = new Map<string, { count: number; latest: string | null }>()
  for (const record of records) {
    const entry = aggregate.get(record.materialId)
    if (entry === undefined) {
      aggregate.set(record.materialId, { count: 1, latest: record.createdAt })
    } else {
      entry.count += 1
      if (entry.latest === null || record.createdAt > entry.latest) entry.latest = record.createdAt
    }
  }
  return materials
    .map((material) => {
      const entry = aggregate.get(material.id)
      return {
        material,
        category: normalizeCategory(material.category),
        recordCount: entry?.count ?? 0,
        latestAt: entry?.latest ?? null
      }
    })
    .sort((a, b) => {
      if (a.latestAt !== b.latestAt) {
        if (a.latestAt === null) return 1
        if (b.latestAt === null) return -1
        return b.latestAt.localeCompare(a.latestAt)
      }
      return a.material.title.localeCompare(b.material.title)
    })
}

/** 分类 → 材料数（分类栏徽标） */
export function countMaterialsByCategory(
  cards: readonly MaterialCardModel[]
): Map<MaterialCategory, number> {
  const counts = new Map<MaterialCategory, number>()
  for (const card of cards) counts.set(card.category, (counts.get(card.category) ?? 0) + 1)
  return counts
}

/** 封面占位渐变：按分类序号轮换 4 档热度令牌（静态类名，便于 Tailwind 扫描） */
const COVER_GRADIENTS = [
  'bg-[linear-gradient(135deg,var(--heat-2),var(--heat-0))]',
  'bg-[linear-gradient(135deg,var(--heat-3),var(--heat-1))]',
  'bg-[linear-gradient(135deg,var(--heat-4),var(--heat-1))]',
  'bg-[linear-gradient(135deg,var(--heat-2),var(--heat-4))]'
] as const

function coverClass(category: MaterialCategory): string {
  const index = COLLECTION_CATEGORIES.indexOf(category)
  return COVER_GRADIENTS[Math.max(index, 0) % COVER_GRADIENTS.length] ?? ''
}

type CollectFilter = 'all' | MaterialCategory

const railButtonClass = (active: boolean): string =>
  cn(
    'flex w-full items-center justify-between gap-2 rounded-[8px] px-3 py-1.5 text-left text-xs transition-colors',
    active
      ? 'bg-accent/15 font-medium text-accent'
      : 'text-secondary hover:bg-surface-2 hover:text-primary'
  )

interface MaterialCardProps {
  card: MaterialCardModel
  selected: boolean
  onToggle: () => void
}

/** 单张材料卡：点击卡片或左上复选框切换选中；选中态 accent ring */
function MaterialCard({ card, selected, onToggle }: MaterialCardProps): React.JSX.Element {
  const { t } = useTranslation()
  const initial = card.material.title.trim().charAt(0).toUpperCase()
  return (
    <Card
      data-testid="collect-card"
      data-material-id={card.material.id}
      onClick={onToggle}
      className={cn(
        'relative cursor-pointer overflow-hidden transition-shadow',
        selected
          ? 'ring-2 ring-accent shadow-[var(--shadow-card)]'
          : 'hover:border-line-strong hover:shadow-[var(--shadow-card)]'
      )}
    >
      <input
        data-testid="collect-check"
        type="checkbox"
        checked={selected}
        aria-label={card.material.title}
        onChange={onToggle}
        onClick={(event) => event.stopPropagation()}
        className="absolute left-2 top-2 z-10 h-4 w-4 cursor-pointer accent-[var(--accent)]"
      />
      <div
        data-testid="collect-card-cover"
        className={cn(
          'relative flex aspect-video items-center justify-center',
          coverClass(card.category)
        )}
      >
        <Star size={26} weight="fill" className="text-primary/60" />
        <span className="absolute bottom-1 right-2 text-2xl font-bold text-primary/25">
          {initial === '' ? '★' : initial}
        </span>
      </div>
      <div className="flex flex-col gap-1.5 p-2.5">
        <span
          data-testid="collect-card-title"
          className="truncate text-xs font-medium text-primary"
          title={card.material.title}
        >
          {card.material.title}
        </span>
        <span
          data-testid="collect-card-meta"
          className="font-mono text-[11px] tabular-nums text-secondary"
        >
          {t('records.collectRecordCount', { count: card.recordCount })}
          {card.latestAt === null ? '' : ` · ${formatCreatedAt(card.latestAt)}`}
        </span>
        <Badge data-testid="collect-card-category" tone="accent" className="self-start">
          {categoryLabel(t, card.category)}
        </Badge>
      </div>
    </Card>
  )
}

export function CollectionView(): React.JSX.Element {
  const { t } = useTranslation()
  const materials = useRecordsStore((state) => state.materials)
  const records = useRecordsStore((state) => state.records)
  const loading = useRecordsStore((state) => state.loading)
  const moveMaterials = useRecordsStore((state) => state.moveMaterials)

  const [filter, setFilter] = useState<CollectFilter>('all')
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [target, setTarget] = useState<'' | MaterialCategory>('')
  const [applying, setApplying] = useState(false)

  const cards = useMemo(() => buildMaterialCards(materials, records), [materials, records])
  const counts = useMemo(() => countMaterialsByCategory(cards), [cards])
  const visible = filter === 'all' ? cards : cards.filter((card) => card.category === filter)

  const toggle = (materialId: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(materialId)) next.delete(materialId)
      else next.add(materialId)
      return next
    })
  }

  const apply = async (): Promise<void> => {
    if (selected.size === 0 || target === '') return
    setApplying(true)
    try {
      const moved = await moveMaterials([...selected], target)
      setSelected(new Set())
      setTarget('')
      if (moved > 0) {
        useToastStore.getState().show(t('records.collectMoved', { count: moved }))
      }
    } finally {
      setApplying(false)
    }
  }

  return (
    <div data-testid="collect-view" className="flex min-h-0 flex-1 gap-4">
      <aside
        data-testid="collect-rail"
        className="sticky top-0 flex w-56 shrink-0 flex-col gap-0.5 self-start rounded-[var(--radius-lg)] border border-line bg-surface-1 p-2 backdrop-blur-xl"
      >
        <button
          type="button"
          data-testid="collect-rail-all"
          data-category="all"
          onClick={() => setFilter('all')}
          className={railButtonClass(filter === 'all')}
        >
          <span className="truncate">{t('records.collectAll')}</span>
          <span data-testid="collect-rail-count" className="tabular-nums text-[11px] text-faint">
            {materials.length}
          </span>
        </button>
        <div className="my-1 h-px bg-line/60" />
        {COLLECTION_CATEGORIES.map((category) => (
          <button
            key={category}
            type="button"
            data-testid="collect-rail-item"
            data-category={category}
            onClick={() => setFilter(category)}
            className={railButtonClass(filter === category)}
          >
            <span className="truncate">{categoryLabel(t, category)}</span>
            <span data-testid="collect-rail-count" className="tabular-nums text-[11px] text-faint">
              {counts.get(category) ?? 0}
            </span>
          </button>
        ))}
      </aside>

      <section className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span data-testid="collect-selected-count" className="text-xs text-secondary">
            {t('records.selectedCount', { count: selected.size })}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-secondary">
              <span>{t('records.targetLabel')}</span>
              <select
                data-testid="collect-target"
                value={target}
                onChange={(event) => setTarget(event.target.value as '' | MaterialCategory)}
                className="h-7 rounded-[8px] border border-line bg-surface-1 px-2 text-[11px] text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
              >
                <option value="">{t('records.targetNone')}</option>
                {COLLECTION_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {categoryLabel(t, category)}
                  </option>
                ))}
              </select>
            </label>
            <Button
              data-testid="collect-apply"
              variant="primary"
              size="sm"
              disabled={selected.size === 0 || target === '' || applying}
              onClick={() => void apply()}
            >
              {t('records.applyMove')}
            </Button>
            <Button
              data-testid="collect-clear"
              variant="ghost"
              size="sm"
              disabled={selected.size === 0}
              onClick={() => setSelected(new Set())}
            >
              {t('records.clearSelection')}
            </Button>
          </div>
        </div>

        {loading && materials.length === 0 ? (
          <div
            data-testid="collect-loading"
            aria-label={t('records.loading')}
            className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3"
          >
            {[0, 1, 2, 3].map((index) => (
              <div
                key={index}
                className="h-48 animate-pulse rounded-[var(--radius-lg)] border border-line bg-surface-2"
              />
            ))}
          </div>
        ) : cards.length === 0 ? (
          <p data-testid="collect-empty" className="py-12 text-center text-xs text-faint">
            {t('records.collectEmpty')}
          </p>
        ) : visible.length === 0 ? (
          <p data-testid="collect-empty-filter" className="py-12 text-center text-xs text-faint">
            {t('records.collectEmptyFilter')}
          </p>
        ) : (
          <ul
            data-testid="collect-grid"
            className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] content-start gap-3"
          >
            {visible.map((card) => (
              <li key={card.material.id}>
                <MaterialCard
                  card={card}
                  selected={selected.has(card.material.id)}
                  onToggle={() => toggle(card.material.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
