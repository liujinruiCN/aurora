import { aggregateActivity, type ActivitySummary } from '@shared/activity'

/**
 * 活动统计服务（Plan 4 T1）：聚合识别记录（library）与练习记录（practice）为
 * 仪表盘/日历/星罐共用的 ActivitySummary。纯视图，绝不回写源文件。
 *
 * 依赖以结构化接口注入（不 import 具体服务），时间戳兼容存储层的 ISO 字符串与
 * epoch 毫秒——纯函数 `aggregateActivity` 只吃毫秒，字符串在此归一。
 * 结果内存缓存 2s：界面多处订阅同一 summary 时避免重复读库。
 */

export interface StatsRecordSource {
  listRecords(): Promise<{ createdAt: string | number }[]>
}

export interface StatsPracticeSource {
  list(): Promise<{ startedAt: string | number; completed: boolean }[]>
}

export interface StatsServiceDeps {
  library: StatsRecordSource
  practice: StatsPracticeSource
  /** 测试注入时钟；默认系统时间 */
  now?: () => Date
}

export interface StatsService {
  summary(): Promise<ActivitySummary>
}

/** 缓存有效期（按注入时钟计）：2s 内重复调用不复读底层 */
const CACHE_TTL_MS = 2000

function toEpochMs(value: string | number): number {
  return typeof value === 'number' ? value : Date.parse(value)
}

export function createStatsService(deps: StatsServiceDeps): StatsService {
  const now = deps.now ?? (() => new Date())
  let cache: { at: number; value: ActivitySummary } | null = null

  async function summary(): Promise<ActivitySummary> {
    const current = now()
    if (cache && current.getTime() - cache.at < CACHE_TTL_MS) return cache.value
    const [records, practices] = await Promise.all([
      deps.library.listRecords(),
      deps.practice.list()
    ])
    const value = aggregateActivity(
      records.map((record) => ({ createdAt: toEpochMs(record.createdAt) })),
      practices.map((practice) => ({
        startedAt: toEpochMs(practice.startedAt),
        completed: practice.completed
      })),
      current
    )
    cache = { at: current.getTime(), value }
    return value
  }

  return { summary }
}
