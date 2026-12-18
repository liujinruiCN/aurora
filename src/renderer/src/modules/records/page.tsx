import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { FolderOpen, Play, Trash, X } from '@phosphor-icons/react'
import { MATERIAL_CATEGORIES, normalizeCategory } from '@shared/library'
import type { MaterialCategory, RecordEntry } from '@shared/library'
import { CollectionView } from '../../components/collection-view'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { cn } from '../../lib/cn'
import { handoffToTeleprompter } from '../../lib/handoff'
import { categoryLabel } from '../../lib/material-category'
import { formatTime } from '../../lib/playback/format'
import { usePlayerStore } from '../../state/player'
import { useToastStore } from '../../state/toast'
import {
  buildRows,
  filterRows,
  formatCreatedAt,
  useRecordsStore,
  type RecordRow
} from '../../state/records'

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

interface RowItemProps {
  row: RecordRow
  busy: boolean
  deleting: boolean
  /** 确认卡「同时删除本地导出文件」勾选态（仅 deleting 时有意义） */
  deleteFiles: boolean
  revealable: boolean
  onEnter: () => void
  onDeleteStart: () => void
  onDeleteCancel: () => void
  onDeleteConfirm: () => void
  onDeleteFilesChange: (checked: boolean) => void
  onCategory: (category: MaterialCategory) => void
  onReveal: () => void
}

/** 单行：标题 + 徽标（首录/同文重录/断链）+ 元信息 + 分类/定位/删除/进入。 */
function RecordRowItem({
  row,
  busy,
  deleting,
  deleteFiles,
  revealable,
  onEnter,
  onDeleteStart,
  onDeleteCancel,
  onDeleteConfirm,
  onDeleteFilesChange,
  onCategory,
  onReveal
}: RowItemProps): React.JSX.Element {
  const { t } = useTranslation()
  const { record, material } = row
  return (
    <Card data-testid="record-row" data-record-id={record.id} className="flex flex-col gap-2 p-3">
      <div className="flex min-w-0 items-center gap-2">
        <span
          data-testid="record-title"
          className="min-w-0 truncate text-sm font-medium text-primary"
          title={record.title}
        >
          {record.title}
        </span>
        {row.siblingCount > 1 &&
          (row.isFirstOfMaterial ? (
            <Badge data-testid="record-badge-first" tone="neutral">
              {t('records.firstRecord')}
            </Badge>
          ) : (
            <Badge data-testid="record-badge-dedupe" tone="accent">
              {t('records.reRecord', { count: row.siblingCount })}
            </Badge>
          ))}
        {row.broken && (
          <Badge
            data-testid="record-badge-broken"
            tone="neutral"
            className="border-warning/40 text-warning"
          >
            {t('records.broken')}
          </Badge>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-secondary">
        <span data-testid="record-created-at" className="font-mono tabular-nums">
          {formatCreatedAt(record.createdAt)}
        </span>
        <span data-testid="record-engine">{record.engine}</span>
        <span data-testid="record-duration" className="font-mono tabular-nums">
          {formatTime(record.durationMs / 1000)}
        </span>
        <span data-testid="record-words" className="tabular-nums">
          {t('records.wordCount', { count: record.wordCount })}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-line/60 pt-2">
        <select
          data-testid="record-category"
          aria-label={t('records.categoryLabel')}
          value={material === null ? 'other' : normalizeCategory(material.category)}
          disabled={material === null}
          onChange={(event) => onCategory(event.target.value as MaterialCategory)}
          className="h-7 rounded-[8px] border border-line bg-surface-1 px-2 text-[11px] text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-50"
        >
          {MATERIAL_CATEGORIES.map((category) => (
            <option key={category} value={category}>
              {categoryLabel(t, category)}
            </option>
          ))}
        </select>

        <div className="ml-auto flex items-center gap-2">
          {revealable && (
            <Button
              data-testid="record-reveal"
              variant="ghost"
              size="sm"
              aria-label={t('records.reveal')}
              title={t('records.reveal')}
              onClick={onReveal}
            >
              <FolderOpen size={14} />
              {t('records.reveal')}
            </Button>
          )}
          {deleting ? (
            <>
              <label className="flex items-center gap-1.5 text-[11px] text-secondary">
                <input
                  data-testid="record-del-files"
                  type="checkbox"
                  checked={deleteFiles}
                  onChange={(event) => onDeleteFilesChange(event.target.checked)}
                  className="accent-[var(--accent)]"
                />
                {t('records.deleteFiles', { count: record.outputs?.length ?? 0 })}
              </label>
              <Button
                data-testid="record-delete-confirm"
                variant="subtle"
                size="sm"
                onClick={onDeleteConfirm}
              >
                {t('records.confirmRemove')}
              </Button>
              <Button
                data-testid="record-delete-cancel"
                variant="ghost"
                size="sm"
                onClick={onDeleteCancel}
              >
                {t('records.cancelRemove')}
              </Button>
            </>
          ) : (
            <Button
              data-testid="record-delete"
              variant="ghost"
              size="sm"
              aria-label={t('records.remove')}
              onClick={onDeleteStart}
            >
              <Trash size={14} />
              {t('records.remove')}
            </Button>
          )}
          <Button
            data-testid="record-enter"
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={onEnter}
          >
            <Play size={13} />
            {t('records.enter')}
          </Button>
        </div>
      </div>
    </Card>
  )
}

/**
 * 识别记录页（Plan 3 T9；Plan 6 T8 增加分类管理 tab）：
 * - 顶部 tabs：列表 | 分类管理（默认列表，切换仅换内容，不重新加载）；
 * - 列表：挂载时 `library:list` 一次加载 → 按 createdAt 倒序的平铺行（同材料徽标：首录 / 同文重录 ×n）；
 *   「进入」= `library:getTranscript` → 共享 handoff（断链仅文稿）→ 跳转提词器；
 *   每行分类下拉写材料（同材料多行同步）、两段式删除（删除 → 确认/取消）；
 *   顶部搜索按标题/记录 id 客户端过滤；断链由 sourceStatus 批量探测一次（T5 删除流程保留）；
 * - 分类管理：CollectionView（左分类栏 + 材料卡片多选 + 目标分类批量移动）。
 */
export default function RecordsPage(): React.JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const loading = useRecordsStore((state) => state.loading)
  const records = useRecordsStore((state) => state.records)
  const materials = useRecordsStore((state) => state.materials)
  const sourceExists = useRecordsStore((state) => state.sourceExists)
  const error = useRecordsStore((state) => state.error)
  const search = useRecordsStore((state) => state.search)
  const load = useRecordsStore((state) => state.load)
  const setSearch = useRecordsStore((state) => state.setSearch)
  const setCategory = useRecordsStore((state) => state.setCategory)
  const removeRecord = useRecordsStore((state) => state.removeRecord)
  const clearError = useRecordsStore((state) => state.clearError)

  /** 顶部 tab：列表（默认，行为不变）/ 分类管理（收藏夹式） */
  const [tab, setTab] = useState<'list' | 'collect'>('list')
  /** 进入失败（正文缺失/交接异常）的内联提示；与 store 错误共用一条错误栏 */
  const [enterError, setEnterError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  /** 两段式删除：非 null 时该行显示确认卡（含连带文件 checkbox，默认不勾） */
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  /** 确认卡「同时删除本地导出文件」勾选态（Plan 6 T5）；每次进入确认态重置 */
  const [deleteFiles, setDeleteFiles] = useState(false)

  useEffect(() => {
    void load()
  }, [load])

  const rows = buildRows(records, materials, sourceExists)
  const filtered = filterRows(rows, search)
  const message = error ?? enterError

  const enter = async (record: RecordEntry): Promise<void> => {
    if (busyId !== null) return
    setBusyId(record.id)
    setEnterError(null)
    try {
      const doc = await window.aurora.library.getTranscript(record.id)
      if (doc === null) {
        setEnterError(t('records.transcriptMissing'))
        return
      }
      const outcome = await handoffToTeleprompter(record, doc, usePlayerStore.getState())
      if (outcome.opened) navigate('/teleprompter')
    } catch (err) {
      setEnterError(errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  const reveal = async (record: RecordEntry): Promise<void> => {
    setEnterError(null)
    try {
      await window.aurora.library.revealSource(record.sourcePath)
    } catch (err) {
      setEnterError(errorMessage(err))
    }
  }

  const startDelete = (recordId: string): void => {
    setPendingDelete(recordId)
    setDeleteFiles(false)
  }

  const cancelDelete = (): void => {
    setPendingDelete(null)
    setDeleteFiles(false)
  }

  const confirmDelete = async (recordId: string): Promise<void> => {
    const withFiles = deleteFiles
    setPendingDelete(null)
    setDeleteFiles(false)
    const result = await removeRecord(recordId, withFiles)
    if (result === null) return
    useToastStore
      .getState()
      .show(
        withFiles && result.removedFiles > 0
          ? t('records.deletedWithFiles', { count: result.removedFiles })
          : t('records.deleted')
      )
  }

  const inputClass =
    'w-64 rounded-[8px] border border-line bg-surface-1 px-3 py-1.5 text-xs text-primary outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-accent/60'

  const tabClass = (active: boolean): string =>
    cn(
      'h-7 rounded-[8px] px-3 text-xs font-medium transition-colors',
      active ? 'bg-accent/15 text-accent' : 'text-secondary hover:text-primary'
    )

  return (
    <div
      data-testid="records-page"
      className={cn(
        'mx-auto flex h-full flex-col gap-4',
        tab === 'list' ? 'max-w-5xl' : 'max-w-6xl'
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <h2 data-testid="records-title" className="shrink-0 text-sm font-semibold text-primary">
            {t('records.title')}
          </h2>
          <div
            role="tablist"
            aria-label={t('records.title')}
            className="flex items-center gap-0.5 rounded-[10px] border border-line bg-surface-2 p-0.5"
          >
            <button
              type="button"
              role="tab"
              data-testid="records-tab-list"
              aria-selected={tab === 'list'}
              onClick={() => setTab('list')}
              className={tabClass(tab === 'list')}
            >
              {t('records.listTab')}
            </button>
            <button
              type="button"
              role="tab"
              data-testid="records-tab-collect"
              aria-selected={tab === 'collect'}
              onClick={() => setTab('collect')}
              className={tabClass(tab === 'collect')}
            >
              {t('records.collectTab')}
            </button>
          </div>
        </div>
        {tab === 'list' && (
          <input
            data-testid="records-search"
            type="search"
            value={search}
            aria-label={t('records.searchPlaceholder')}
            placeholder={t('records.searchPlaceholder')}
            onChange={(event) => setSearch(event.target.value)}
            className={inputClass}
          />
        )}
      </div>

      {message !== null && (
        <div
          data-testid="records-error"
          role="alert"
          className="flex items-center gap-2 rounded-[var(--radius-md)] border border-danger/30 bg-danger/10 py-1 pl-3 pr-1"
        >
          <span className="min-w-0 flex-1 truncate text-xs text-danger">{message}</span>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('records.errorDismiss')}
            title={t('records.errorDismiss')}
            onClick={() => {
              clearError()
              setEnterError(null)
            }}
          >
            <X size={14} />
          </Button>
        </div>
      )}

      {tab === 'collect' ? (
        <CollectionView />
      ) : loading && records.length === 0 ? (
        <p data-testid="records-loading" className="mt-6 text-center text-xs text-faint">
          {t('records.loading')}
        </p>
      ) : records.length === 0 ? (
        <p data-testid="records-empty" className="mt-6 text-center text-xs text-faint">
          {t('records.empty')}
        </p>
      ) : filtered.length === 0 ? (
        <p data-testid="records-empty-search" className="mt-6 text-center text-xs text-faint">
          {t('records.emptySearch')}
        </p>
      ) : (
        <ul
          data-testid="record-list"
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1"
        >
          {filtered.map((row) => (
            <li key={row.record.id}>
              <RecordRowItem
                row={row}
                busy={busyId !== null}
                deleting={pendingDelete === row.record.id}
                deleteFiles={deleteFiles}
                revealable={sourceExists[row.record.sourcePath] === true}
                onEnter={() => void enter(row.record)}
                onDeleteStart={() => startDelete(row.record.id)}
                onDeleteCancel={cancelDelete}
                onDeleteConfirm={() => void confirmDelete(row.record.id)}
                onDeleteFilesChange={setDeleteFiles}
                onCategory={(category) => void setCategory(row.record.materialId, category)}
                onReveal={() => void reveal(row.record)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
