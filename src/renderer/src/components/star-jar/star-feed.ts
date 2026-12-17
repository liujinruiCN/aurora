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

/** 一颗仍在播放补星动画的星：实例索引 + 自己的下落开始时间 */
export interface SpawnFlight {
  /** 实例索引（罐底→顶层序） */
  index: number
  /** 该星补星动画的开始时间（performance.now()，刷新不重置） */
  startedAt: number
}

export interface SpawnReconcile {
  /** 仍在可见范围内的旧在飞补星（各自 startedAt 原样保留，刷新不得改写它们的起点） */
  kept: SpawnFlight[]
  /** 本次新增、需要从罐口开始下落的实例索引（[cur, next) 中去掉已在飞的） */
  added: number[]
}

/**
 * 补星快照结算（Plan 5 T7，纯函数）：点数刷新时合并「旧的在飞补星」与「本次新增补星」。
 * - 旧补星动画未结束就再次刷新时，其矩阵不得被重写（否则会从槽位/罐口跳变 = pop）；
 *   因此 kept 保留各自 startedAt，只由 useFrame 继续推进；
 * - added = [cur, next) 内尚未在飞的索引（cur/next 为刷新前后的可见星数，已按 cap 收敛）；
 * - 超出 next 的旧在飞索引直接丢弃（实例已不可见）。
 * 入参不做修改，返回新数组。
 */
export function reconcileSpawn(
  cur: number,
  next: number,
  inFlight: readonly SpawnFlight[]
): SpawnReconcile {
  const from = Math.max(0, Math.floor(cur))
  const to = Math.max(0, Math.floor(next))
  const kept = inFlight.filter((flight) => flight.index < to)
  const flying = new Set(kept.map((flight) => flight.index))
  const added: number[] = []
  for (let index = from; index < to; index++) {
    if (!flying.has(index)) added.push(index)
  }
  return { kept, added }
}
