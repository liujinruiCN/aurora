import { create } from 'zustand'
import type { MaterialCategory, MaterialEntry, RecordEntry } from '@shared/library'

/**
 * 记录页（Plan 3 T9）状态：
 * - `load()` 一次拉取 records+materials 并批量探测源文件存在性（断链徽标）；
 * - 列表按 createdAt 倒序在渲染进程完成（主进程只给索引快照）；
 * - `setCategory` / `removeRecord` 写主进程材料库后本地同步（删除后整表重载）。
 */

export interface RecordRow {
  record: RecordEntry
  /** 关联材料；索引损坏时可能缺失（行仍可展示，仅分类下拉禁用） */
  material: MaterialEntry | null
  /** 同材料记录数（含自身）；>1 时展示「首录 / 同文重录 ×n」徽标 */
  siblingCount: number
  /** 同材料最早一条（首录） */
  isFirstOfMaterial: boolean
  /** 断链：audio/video 源文件探测为不存在（文本类源不参与断链判定） */
  broken: boolean
}

const compareCreatedAsc = (a: RecordEntry, b: RecordEntry): number =>
  a.createdAt.localeCompare(b.createdAt)

/**
 * 记录 → 行视图（纯函数，便于单测）：
 * - 倒序排序（ISO 字符串字典序即时序；稳定排序保留追加序作为同刻次序）；
 * - 同材料最早一条为首录，其余为同文重录；
 * - 材料 activeRecordId 悬空（指向已删除记录）或材料缺失均不抛错。
 */
export function buildRows(
  records: readonly RecordEntry[],
  materials: readonly MaterialEntry[],
  sourceExists: Readonly<Record<string, boolean>> = {}
): RecordRow[] {
  const materialById = new Map(materials.map((material) => [material.id, material]))
  const byMaterial = new Map<string, RecordEntry[]>()
  for (const record of records) {
    const list = byMaterial.get(record.materialId)
    if (list) list.push(record)
    else byMaterial.set(record.materialId, [record])
  }
  const firstOfMaterial = new Map<string, string>()
  for (const [materialId, list] of byMaterial) {
    const earliest = [...list].sort(compareCreatedAsc)[0]
    if (earliest) firstOfMaterial.set(materialId, earliest.id)
  }
  return [...records].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((record) => ({
    record,
    material: materialById.get(record.materialId) ?? null,
    siblingCount: byMaterial.get(record.materialId)?.length ?? 1,
    isFirstOfMaterial: firstOfMaterial.get(record.materialId) === record.id,
    broken:
      (record.sourceType === 'audio' || record.sourceType === 'video') &&
      sourceExists[record.sourcePath] === false
  }))
}

/** 搜索过滤：空查询返回全部；命中标题或记录 id（大小写不敏感） */
export function filterRows(rows: readonly RecordRow[], search: string): RecordRow[] {
  const query = search.trim().toLowerCase()
  if (query === '') return [...rows]
  return rows.filter(
    ({ record }) =>
      record.title.toLowerCase().includes(query) || record.id.toLowerCase().includes(query)
  )
}

/** createdAt（ISO）→ 本地时间 `YYYY-MM-DD HH:mm`；非法输入原样返回（不抛错） */
export function formatCreatedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export interface RecordsState {
  loading: boolean
  records: RecordEntry[]
  materials: MaterialEntry[]
  /** sourcePath → 是否存在（探测失败的路径缺省视为存在，避免误报断链） */
  sourceExists: Record<string, boolean>
  error: string | null
  search: string
  load(): Promise<void>
  setSearch(value: string): void
  setCategory(materialId: string, category: MaterialCategory): Promise<void>
  /**
   * 批量移动材料分类（分类管理页，Plan 6 T8）：按 materialId 去重后顺序调用 setCategory；
   * 先做本地乐观更新，全部尝试后整表重载对账。返回成功移动的材料数。
   */
  moveMaterials(materialIds: readonly string[], category: MaterialCategory): Promise<number>
  /** 删除记录；deleteFiles=true 时连带清理本地导出文件与转写正文。失败返回 null */
  removeRecord(recordId: string, deleteFiles?: boolean): Promise<{ removedFiles: number } | null>
  clearError(): void
}

/** 去重路径列表（同源文件多条记录只探测一次） */
function uniquePaths(records: readonly RecordEntry[]): string[] {
  return [...new Set(records.map((record) => record.sourcePath))]
}

export const useRecordsStore = create<RecordsState>((set, get) => {
  // StrictMode 双挂载 / 删除后重载并发时共享同一在途加载，避免重复 IPC
  let inflight: Promise<void> | null = null

  async function fetchSnapshot(): Promise<void> {
    set({ loading: true, error: null })
    try {
      const snapshot = await window.aurora.library.list()
      let sourceExists: Record<string, boolean> = {}
      try {
        const paths = uniquePaths(snapshot.records)
        if (paths.length > 0) {
          const flags = await window.aurora.library.sourceStatus(paths)
          paths.forEach((path, index) => {
            sourceExists[path] = flags[index] === true
          })
        }
      } catch {
        // 探测失败不阻塞列表：全部按「未知」处理（不显示断链徽标）
        sourceExists = {}
      }
      set({
        records: snapshot.records,
        materials: snapshot.materials,
        sourceExists,
        loading: false
      })
    } catch (err) {
      set({ error: errorMessage(err), loading: false })
    }
  }

  return {
    loading: false,
    records: [],
    materials: [],
    sourceExists: {},
    error: null,
    search: '',

    load() {
      if (inflight === null) {
        inflight = fetchSnapshot().finally(() => {
          inflight = null
        })
      }
      return inflight
    },

    setSearch(value) {
      set({ search: value })
    },

    async setCategory(materialId, category) {
      try {
        const updated = await window.aurora.library.setCategory(materialId, category)
        set({
          materials: get().materials.map((material) =>
            material.id === updated.id ? updated : material
          )
        })
      } catch (err) {
        set({ error: errorMessage(err) })
      }
    },

    async moveMaterials(materialIds, category) {
      // 材料可能在选集中重复（记录侧重复），这里按 materialId 去重保证每个材料只写一次
      const unique = [...new Set(materialIds)]
      if (unique.length === 0) return 0
      const wanted = new Set(unique)
      // 乐观更新：先本地生效（分类栏/卡片立即反映），失败时由尾部整表重载回滚
      set({
        materials: get().materials.map((material) =>
          wanted.has(material.id) ? { ...material, category } : material
        )
      })
      let moved = 0
      let failure: string | null = null
      for (const materialId of unique) {
        try {
          await window.aurora.library.setCategory(materialId, category)
          moved += 1
        } catch (err) {
          failure = failure ?? errorMessage(err)
        }
      }
      await get().load()
      if (failure !== null) set({ error: failure })
      return moved
    },

    async removeRecord(recordId, deleteFiles = false) {
      let result: { removedFiles: number }
      try {
        result = await window.aurora.library.removeRecord(recordId, deleteFiles)
      } catch (err) {
        set({ error: errorMessage(err) })
        return null
      }
      await get().load()
      return result
    },

    clearError() {
      set({ error: null })
    }
  }
})
