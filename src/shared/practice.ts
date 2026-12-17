/** 一次练习上报记录（practice.json 的元素，Plan 2 §5.7）。 */
export interface PracticeRecord {
  id: string
  mediaPath: string
  /** ISO 时间戳（上报时刻） */
  startedAt: string
  listenedMs: number
  durationMs: number
  /** durationMs > 0 且 listenedMs / durationMs ≥ 0.8 */
  completed: boolean
}

export interface PracticeReportInput {
  mediaPath: string
  listenedMs: number
  durationMs: number
}

/** 完成阈值：收听比例 ≥ 0.8 记为完成（与 spec 口径一致）。 */
export const PRACTICE_COMPLETE_RATIO = 0.8
