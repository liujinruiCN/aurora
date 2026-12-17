/**
 * 星流纯函数（Plan 4 T5）：把「点数变化」翻译成动画事件。
 * 抽出来是为了在 jsdom 里可测——3D 组件本身无法断言内部动画，
 * 但「多出几颗星、有没有跨过里程碑」全在这里决定。
 */

/** 单帧最多补的星数（与 3D 场景实例上限一致） */
export const STAR_CAP = 200

/** 里程碑步长：每 10 分一次闪光 */
export const MILESTONE_STEP = 10

export interface StarEvents {
  /** 本次应新落入罐中的星数（已按 cap 截断） */
  spawn: number
  /** 本次跨过的里程碑（10 的倍数，升序） */
  milestonesReached: number[]
}

/**
 * 计算 prev → next 的星流事件：
 * - delta > 0 → spawn = min(delta, max(cap, 0))；
 * - milestonesReached = (prev, next] 内所有 MILESTONE_STEP 的倍数；
 * - delta ≤ 0（点数不变/回退）→ spawn 0、无里程碑。
 * `cap` 只限制动画规模，不裁剪里程碑（闪光与实例数量无关）。
 */
export function nextStarEvents(prev: number, next: number, cap = STAR_CAP): StarEvents {
  const delta = next - prev
  if (!Number.isFinite(delta) || delta <= 0) {
    return { spawn: 0, milestonesReached: [] }
  }

  const milestonesReached: number[] = []
  const firstMultiple = Math.floor(prev / MILESTONE_STEP) * MILESTONE_STEP + MILESTONE_STEP
  for (let value = firstMultiple; value <= next; value += MILESTONE_STEP) {
    // (prev, next]：恰在 prev 上的里程碑不算「跨越」
    if (value > prev) milestonesReached.push(value)
  }

  return { spawn: Math.min(delta, Math.max(cap, 0)), milestonesReached }
}
