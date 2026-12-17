import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { ArrowClockwise, ArrowRight, Trash } from '@phosphor-icons/react'
import {
  LESSON_CATEGORIES,
  PRE_CATEGORIES,
  normalizeCategory,
  type MaterialEntry,
  type RecordEntry
} from '@shared/library'
import { WEEKLY_LESSON_TARGET, type WeekSet } from '@shared/weekset'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import { Card } from '../../../components/ui/card'
import { handoffToTeleprompter } from '../../../lib/handoff'
import { usePlayerStore } from '../../../state/player'

/**
 * 本周任务卡（Plan 4 T3）：
 * - 挂载并行拉 `week:get`（同周幂等抽题）与 `library:list`（材料标题 / 记录源）；
 * - 2 课 + 1 pre 逐行可点：材料 activeRecordId → `library:getTranscript` →
 *   共享 handoff（媒体 auto，断链仅文稿）→ 跳提词器；正文/记录缺失内联报错；
 * - 材料 id 在库里找不到（已删除）→ 禁用行 + 提示重抽（不抛错）；
 * - 存储集合完全悬空（所有已抽 id 都无对应材料）且 lesson/pre 抽题池非空 →
 *   自动重抽一次（guard ref 防循环；失败保留原集合）；
 * - 缺口（lessons < 2 或 pre 缺失）→ 缺口行 + 「去记录页分类」跳转；
 * - 「重抽」两步内联确认 → `week:redraw` 覆盖并重渲染。
 */

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** 抽题池非空：存在参与抽题的 lesson-* / pre-* 材料（旧值经归一化） */
function hasDrawablePools(materials: readonly MaterialEntry[]): boolean {
  return materials.some((material) => {
    const category = normalizeCategory(material.category)
    return (
      (LESSON_CATEGORIES as readonly string[]).includes(category) ||
      (PRE_CATEGORIES as readonly string[]).includes(category)
    )
  })
}

/** 存储集合完全悬空：至少抽过 1 个 id，且全部 id 都无对应材料 */
function isFullyMissing(set: WeekSet, materialIds: ReadonlySet<string>): boolean {
  const drawn = set.pre === null ? set.lessons : [...set.lessons, set.pre]
  return drawn.length > 0 && drawn.every((id) => !materialIds.has(id))
}

interface WeekRow {
  kind: 'lesson' | 'pre'
  /** 材料 id（week.lessons / week.pre 中的值） */
  id: string
}

export function WeekSetCard(): React.JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()

  const [weekSet, setWeekSet] = useState<WeekSet | null>(null)
  const [materials, setMaterials] = useState<MaterialEntry[]>([])
  const [records, setRecords] = useState<RecordEntry[]>([])
  const [loading, setLoading] = useState(true)
  /** 重抽两步确认：true 时按钮变为「确认重抽」 */
  const [confirmingRedraw, setConfirmingRedraw] = useState(false)
  /** 交接进行中的材料 id（行级防抖） */
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** 自动重抽 guard：每次挂载最多触发一次，避免「重抽仍是悬空集合」时无限循环 */
  const autoRedrawRef = useRef(false)

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [set, snapshot] = await Promise.all([
          window.aurora.week.get(),
          window.aurora.library.list()
        ])
        if (!alive) return
        setWeekSet(set)
        setMaterials(snapshot.materials)
        setRecords(snapshot.records)
        // 存储集合完全悬空（所有已抽 id 都无材料）且抽题池非空：自动重抽一次
        const materialIds = new Set(snapshot.materials.map((material) => material.id))
        if (
          !autoRedrawRef.current &&
          isFullyMissing(set, materialIds) &&
          hasDrawablePools(snapshot.materials)
        ) {
          autoRedrawRef.current = true
          try {
            const redrawn = await window.aurora.week.redraw()
            if (alive) setWeekSet(redrawn)
          } catch {
            // 自动重抽失败：保留已存集合（行内禁用 + 提示手动重抽），不打断其余卡片
          }
        }
      } catch (err) {
        if (alive) setError(errorMessage(err))
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  const materialById = useMemo(
    () => new Map(materials.map((material) => [material.id, material])),
    [materials]
  )
  const recordsById = useMemo(() => new Map(records.map((record) => [record.id, record])), [records])

  const rows: WeekRow[] = useMemo(() => {
    if (!weekSet) return []
    const list: WeekRow[] = weekSet.lessons.map((id) => ({ kind: 'lesson', id }))
    if (weekSet.pre !== null) list.push({ kind: 'pre', id: weekSet.pre })
    return list
  }, [weekSet])

  const missingLessons = weekSet === null ? 0 : WEEKLY_LESSON_TARGET - weekSet.lessons.length
  const missingPre = weekSet !== null && weekSet.pre === null

  const redraw = async (): Promise<void> => {
    setConfirmingRedraw(false)
    setError(null)
    try {
      setWeekSet(await window.aurora.week.redraw())
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const openMaterial = async (material: MaterialEntry): Promise<void> => {
    if (busyId !== null) return
    setBusyId(material.id)
    setError(null)
    try {
      const record = recordsById.get(material.activeRecordId)
      if (!record) {
        setError(t('dashboard.weekOpenFailed'))
        return
      }
      const doc = await window.aurora.library.getTranscript(record.id)
      if (doc === null) {
        setError(t('dashboard.weekOpenFailed'))
        return
      }
      const outcome = await handoffToTeleprompter(record, doc, usePlayerStore.getState())
      if (outcome.opened) navigate('/teleprompter')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Card data-testid="week-set-card" className="p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-sm font-semibold">{t('dashboard.weekTitle')}</h3>
          {weekSet !== null && <Badge tone="neutral">{weekSet.week}</Badge>}
        </div>
        <Button
          data-testid={confirmingRedraw ? 'week-redraw-confirm' : 'week-redraw'}
          variant={confirmingRedraw ? 'primary' : 'ghost'}
          size="sm"
          disabled={loading}
          onClick={() => {
            if (confirmingRedraw) void redraw()
            else setConfirmingRedraw(true)
          }}
        >
          <ArrowClockwise size={13} />
          {confirmingRedraw ? t('dashboard.weekRedrawConfirm') : t('dashboard.weekRedraw')}
        </Button>
      </div>

      {error !== null && (
        <p
          data-testid="week-error"
          role="alert"
          className="mt-2 rounded-[8px] border border-danger/30 bg-danger/10 px-2 py-1 text-[11px] text-danger"
        >
          {error}
        </p>
      )}

      {loading ? (
        <div data-testid="week-loading" className="mt-3 flex flex-col gap-2" aria-hidden>
          <div className="h-8 animate-pulse rounded-[8px] bg-surface-2" />
          <div className="h-8 animate-pulse rounded-[8px] bg-surface-2" />
          <div className="h-8 animate-pulse rounded-[8px] bg-surface-2" />
        </div>
      ) : weekSet === null ? null : (
        <>
          <ul className="mt-3 flex flex-col gap-1.5">
            {rows.map((row) => {
              const material = materialById.get(row.id)
              if (!material) {
                return (
                  <li key={`${row.kind}-${row.id}`}>
                    <div
                      data-testid="week-row-removed"
                      aria-disabled="true"
                      className="flex items-center gap-2 rounded-[8px] border border-dashed border-line px-3 py-2 text-xs text-faint"
                    >
                      <Trash size={14} />
                      <span className="font-medium">{t('dashboard.weekRemoved')}</span>
                      <span className="ml-auto text-[11px]">
                        {t('dashboard.weekRemovedHint')}
                      </span>
                    </div>
                  </li>
                )
              }
              return (
                <li key={`${row.kind}-${row.id}`}>
                  <button
                    type="button"
                    data-testid={`week-row-${row.kind}`}
                    disabled={busyId !== null}
                    onClick={() => void openMaterial(material)}
                    title={material.title}
                    className="group flex w-full items-center gap-2 rounded-[8px] border border-line bg-surface-2 px-3 py-2 text-left text-xs text-primary outline-none transition-colors hover:border-line-strong hover:bg-elevated focus-visible:ring-2 focus-visible:ring-accent/60 disabled:pointer-events-none disabled:opacity-60"
                  >
                    <span className="truncate font-medium">{material.title}</span>
                    <ArrowRight
                      size={13}
                      className="ml-auto shrink-0 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-accent"
                    />
                  </button>
                </li>
              )
            })}
          </ul>

          {(missingLessons > 0 || missingPre) && (
            <div
              data-testid="week-shortage"
              className="mt-2 flex flex-col gap-1.5 rounded-[8px] border border-warning/30 bg-warning/5 px-3 py-2"
            >
              {missingLessons > 0 && (
                <p data-testid="week-shortage-lessons" className="text-[11px] text-warning">
                  {t('dashboard.weekShortageLessons', { count: missingLessons })}
                </p>
              )}
              {missingPre && (
                <p data-testid="week-shortage-pre" className="text-[11px] text-warning">
                  {t('dashboard.weekShortagePre')}
                </p>
              )}
              <Button
                data-testid="week-go-categorize"
                variant="subtle"
                size="sm"
                className="mt-1 self-start"
                onClick={() => navigate('/records')}
              >
                {t('dashboard.weekGoCategorize')}
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  )
}
