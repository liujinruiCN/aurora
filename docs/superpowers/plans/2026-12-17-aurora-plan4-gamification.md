# Aurora 计划 4：学习日历 + 双维度积分 + 3D 星罐 + 本周抽题 + sherpa 质量层

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把「每天练习」变成可见的正反馈：真实学习日历热力图与双维度积分（识别+练习）、3D 折纸星玻璃罐动效、老师式「本周抽题（2 课文 + 1 pre）」、设置页与模型管理器、sherpa 质量识别引擎（SenseVoice/Paraformer 运行时激活）；并清偿 Plan 3 终审指派的入口条件（sherpa TTS 单例缓存 + 移出主线程）。

**Architecture:** 主进程新增 `StatsService`（聚合 records/index.json + practice.json，不双写）与 `WeekService`（按 ISO 周抽题，rng 注入）；共享枚举扩展 `MaterialCategory`（保留旧值兼容）；仪表盘/日历/星罐全部读同一 `activity:summary`；3D 星罐用 @react-three/fiber（新依赖），JS 动效服从 prefers-reduced-motion；sherpa 识别与 TTS 都走「运行时激活 + 运行器注入」既有模式，TTS 生成移入 worker_threads。

**Spec:** `docs/superpowers/specs/2026-12-17-aurora-design.md`（§6 数据模型、M6/M7、本周任务；Plan 3 终审 Important#1/2 与除级门槛）

## Global Constraints

- 纯聚合视图：`activity:summary` 由两类记录现算（文件 mtime 缓存 ≤2s），绝不回写源文件。
- 积分口径（已裁定）：识别 +1/次、练习完成 +1/次（completed=true）；星数=积分；热力等级沿用 [1,2,4,7] 阈值作用于 (识别+练习) 计数。
- `MaterialCategory` 扩展为 `'lesson-1'...'lesson-10' | 'pre-intro' | 'pre-childhood' | 'pre-traffic' | 'pre-house' | 'other'`；旧值 `'lesson' | 'pre'` 保留为**只读兼容值**（读取合法、新写入不得使用；迁移规则：旧 lesson→other、旧 pre→pre-intro，读取时映射）。
- 抽题：每 ISO 周一条 WeekSet（首次读取即抽并持久化；重抽=覆盖）；从材料库按类别随机且不重复抽 2 个不同 lesson-N + 1 个 pre-*；材料不足时返回缺口信息（UI 提示），不得抛错。
- 3D：新依赖 @react-three/fiber + @react-three/drei + three；非当前路由停止渲染（visibility 驱动），≤200 实例，reduced-motion 静态。
- sherpa 引擎/模型一律「目录存在才 available」，缺失不影响其余功能；主进程严禁同步大计算（TTS 生成入 worker）。
- 文案 zh/en 对等；令牌类颜色；既有 291+1skip 与 3 e2e 基线保持绿。

---

## 文件结构总览

```
src/shared/activity.ts                 # DailyActivity/ActivitySummary 类型与聚合纯函数（阈值、streak）
src/shared/weekset.ts                  # isoWeekKey(date)→'2026-W51'、drawWeekSet(materials, rng) 纯函数
src/shared/library.ts                  # 修改：MaterialCategory 扩展 + 兼容映射函数
src/main/services/stats.ts             # 读 library+practice → ActivitySummary（mtime 缓存）
src/main/services/week.ts              # library/weekly.json 读写 + 抽题（注入 rng）
src/main/services/library.ts           # 修改：setCategory 新枚举校验 + 兼容映射
src/main/services/providers/tts-sherpa.ts  # 修改：单例引擎缓存 + mtime 失效
src/main/services/providers/tts-sherpa-worker.ts + tts-sherpa.ts  # worker 线程执行 generate
src/main/services/providers/sherpa-asr.ts   # 新增：sensevoice/paraformer provider（离线识别，注入加载器）
src/main/services/models.ts            # 修改：catalog 增 sensevoice/paraformer/ct-punc/silero-vad 条目与 tts 目录约定
src/main/ipc.ts                        # bindStats/bindWeek/bindModelsProgress；engines 合并新 provider
src/main/index.ts                      # 接线；models:progress 事件广播
src/preload/index.ts / src/shared/ipc.ts    # 新通道（activity:summary, week:get, week:redraw, models:download(progress events), models:import, models:remove）
src/renderer/src/state/stats.ts        # zustand：summary 缓存 + 刷新
src/renderer/src/components/charts/heatmap-full.tsx   # 年视图 GitHub 式热力图
src/renderer/src/components/star-jar/jar3d.tsx        # R3F 玻璃罐 + 折纸星 instanced
src/renderer/src/components/star-jar/star-feed.ts     # 星流：points 增量→掉落事件（纯函数可测）
src/renderer/src/modules/calendar/page.tsx            # 学习日历页（替换占位）
src/renderer/src/modules/dashboard/components/{week-set-card.tsx, stat-card 复用}   # 本周任务卡 + 真实数据接线
src/renderer/src/modules/dashboard/page.tsx           # 修改：真实 stats/星罐/日历
src/renderer/src/modules/settings/page.tsx            # 设置页（替换占位：外观/语言/模型管理）
src/renderer/src/modules/settings/components/model-manager.tsx
src/renderer/src/locales/*.ts          # calendar.*/settings.*/dashboard.week* 键
e2e/activity.spec.ts                   # 日历/星罐/抽题 e2e
test/*                                 # 各 TDD
```

---

### Task 1: 共享聚合纯函数 + StatsService（TDD）

**Files:** Create `src/shared/activity.ts`、`src/main/services/stats.ts`、`test/activity.test.ts`、`test/stats.test.ts`。

**Interfaces:**
- `interface DayActivity { date: string; recognitions: number; practices: number; points: number }`
- `interface ActivitySummary { days: Record<string, DayActivity>; totals: { recognitions: number; practices: number; points: number; streakDays: number }; generatedAt: number }`
- `aggregateActivity(records: {createdAt: number}[] , practices: {startedAt: number; completed: boolean}[], now: Date): ActivitySummary` — 本地日 key；points = recognitions + completedPractices；streak：从今天（或昨天，若今天无活动但昨天有）回溯连续有点的天数。
- `createStatsService(deps: { library: { listRecords(): Promise<{createdAt:number}[]> }; practice: { list(): Promise<{startedAt:number; completed:boolean}[]> }; now?: () => Date }): { summary(): Promise<ActivitySummary> }` — 2s 内存缓存。
- IPC `activity:summary` + preload `activity.summary()`。

TDD：聚合（同日合并、跨日、streak 含昨天起算、空库全零）、缓存（now 注入两次调用只读一次库）。

### Task 2: 分类枚举扩展 + WeekSet 抽取（TDD）

**Files:** Modify `src/shared/library.ts`（`MaterialCategory` 联合 + `normalizeCategory(raw): MaterialCategory` 旧值映射 `lesson→other`、`pre→pre-intro`）；Modify `src/main/services/library.ts`（setCategory 校验用新枚举+映射）；Create `src/shared/weekset.ts`、`src/main/services/week.ts`、`test/weekset.test.ts`、`test/week-service.test.ts`。

**Interfaces:**
- `isoWeekKey(d: Date): string`（'2026-W51'，ISO-8601 周）。
- `drawWeekSet(materials: {id;category;title}[], rng: () => number): { lessons: string[]; pre: string | null; missing: { lessons: number; pre: boolean } }` — lessons 从 `lesson-1..10` 池去重抽 2；pre 从 pre-* 池抽 1；不足时减少数量并在 missing 标记。
- `createWeekService(deps: { library; file: string; rng?: () => number; now?: () => Date })`：`get(): Promise<WeekSet>`（无则抽+持久化，原子写；损坏回退重抽）、`redraw(): Promise<WeekSet>`、`WeekSet = { week: string; lessons: string[]; pre: string | null; createdAt: number }`。
- IPC `week:get`/`week:redraw`；preload `week.get/redraw`。
- Settings/records 分类下拉同步新枚举（records 页 category select options 更新；旧值显示为「未分类（旧）」只读）。

TDD：isoWeek 边界（周日夜/周一晨、年界 2027-01-01→2026-W53）、drawWeekSet 去重与不足、service 幂等（同周两次 get 相同）、redraw 覆盖。

### Task 3: 仪表盘真实接线 + 本周任务卡

**Files:** Create `src/renderer/src/state/stats.ts`、`src/renderer/src/modules/dashboard/components/week-set-card.tsx`；Modify `dashboard/page.tsx`、`recent-list.tsx`（用 records 真数据前 3 条） ，locales。

**Interfaces:** stats store `{ summary, refresh() }`（挂载+每 60s+页面可见时刷新）；统计卡=识别总数/连续天数/积分；MiniCalendar counts=days→{count=recognitions+practices}；StarJar 暂用 points 真值（3D 在 T5）；WeekSetCard：显示本周抽到的 2 课+1 pre（材料标题，材料未分类提示「去记录页分类」+ 跳转按钮），「重抽」按钮（confirm inline 两步），点击材料→查其 activeRecordId transcript→openTranscript+媒体（复用 handoff helper；media 缺失走 doc-only）→ 跳提词器；缺口时显示「材料不足：还需要 N 篇课文 / 1 篇 pre」。测试：卡片渲染集合、重抽调用 IPC、导航。

### Task 4: 学习日历页（年热力图 + 月历 + 当日详情）

**Files:** Create `modules/calendar/page.tsx`、`components/charts/heatmap-full.tsx`；registry 换真页；locales。

**Interfaces:** 年视图：53 周×7 行列 SVG/canvas grid（令牌热色 5 档，hover title），月份标签行；右侧月历（当前月，日格显示点数，今日高亮）；下方选中日详情（识别/练习条数 + 当日 records 列表迷你版，点击进入）。props 纯数据驱动，`buildHeatmapWeeks` 复用（end=今天,weeks=53)。测试：年格数 371、level 映射沿用、选中日切换详情（jsdom）。

### Task 5: 3D 折纸星玻璃罐（R3F + 可测星流）

**Files:** `npm i three @react-three/fiber @react-three/drei @types/three`；Create `components/star-jar/jar3d.tsx`、`star-feed.ts`、`test/star-feed.test.ts`、`test/jar3d.test.tsx`（jsdom 下 mock R3F canvas?——jar 组件以 dynamic import + `Canvas frameloop`；jsdom 测试仅测 star-feed 与「canvas 存在性（mock three 渲染器不可行→断言组件在无 WebGL 时降级为静态计数视图）」）。

**Interfaces:**
- `nextStarEvents(prevPoints: number, nextPoints: number, cap = 200): { spawn: number; milestonesReached: number[] }`（纯函数：增量>0 时 spawn=min(delta, cap)，10 的倍数里程碑）。
- Jar3D props `{ points, active }`：R3F Canvas（低 DPR 上限 2，`dpr={[1,2]}`）：玻璃罐（Lathe/圆柱 + MeshPhysicalMaterial transmission 0.9, roughness 0.15），星=instanced low-poly（Octahedron 变形/自建 star geometry）总数 min(points,200)，落入动画：spawn 时从罐口贝塞尔落至堆顶（1.2s），闲时整体呼吸浮动（≤240ms 交互、循环动效允许）；里程碑闪光（点光强度脉冲 0.6s）；`active=false` 时 `frameloop='never'`；无 WebGL（创建失败 catch）→ 静态玻璃罐图 + 数字。
- Dashboard StarJar 用 Jar3D 小尺寸替换，仪表盘顶部大星罐在 calendar 页？——裁定：星罐主展示在日历页顶部（大），仪表盘保留小卡;测试：star-feed 边界（0 增量、跨里程碑、cap）。

### Task 6: sherpa TTS 单例 + worker 线程（清偿 Plan 3 入口条件）

**Files:** Modify `providers/tts-sherpa.ts`；Create `providers/tts-sherpa-worker.mjs`（worker_threads：加载 sherpa-onnx-node → OfflineTts 单例 → onmessage {text,modelDir,speed} → 回传 samples Transferable）；`test/tts-sherpa-worker.test.ts`（fake worker 模拟消息协议；真 worker 集成测试 skipIf 模型缺失，一次 ≤20s）。

**Interfaces:** `createSherpaTtsProvider(deps)` 内部改为：懒启动 Worker 一次；请求队列串行；超时 120s+ kill-restart；worker 崩溃→回退 SAPI（上层选择器已存在，provider 抛 `sherpa-worker-failed` 由 service 捕获转 SAPI，新增该回退逻辑+测试）。保持对外 `synthesize` 契约不变。

### Task 7: 设置页 + 模型管理器（含下载进度事件）

**Files:** Create `modules/settings/page.tsx`、`components/model-manager.tsx`；Modify registry、`src/main/ipc.ts`（`models:download` 启动后经 `models:progress {id,received,total}` 广播（复用 modelManager.onProgress→webContents 广播）、`models:import`、`models:remove`）、preload、locales。

**Interfaces:** 设置页三卡：外观（主题三选+语言，复用 store）、存储（模型目录显示+打开目录）、模型管理（catalog 列表：名称/大小/状态 present|missing + 下载按钮（进度条 push 事件）/导入文件/删除；ocra/tts 目录说明）。测试：model-manager 渲染状态矩阵、下载调用与进度更新（mock 事件）、导入/删除调用。

### Task 8: sherpa 质量识别引擎（SenseVoice / Paraformer）

**Files:** Create `services/providers/sherpa-asr.ts`、catalog 增 `sensevoice`（int8 onnx ~250MB, ModelScope csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17 或 ghproxy sherpa-onnx release `sherpa-onnx-sense-voice-...tar.bz2`）、`paraformer-zh`（~1GB 可选，标为 recommended 下载）条目；EngineId 扩展 `'sensevoice' | 'paraformer-zh'`；registry 条件注册（模型目录存在才 available）；recognize：动态 require sherpa-onnx-node `OfflineRecognizer`（config per typings，注入 loadModule）+ 复用 16k wav → 单段结果（词级时间戳不可用→segments 有 start/end=None? 裁定：sherpa 无时间戳，输出整段 start=0/end=duration words=[]，由 interpolate 兜底，UI 注「近似跟随」）；engines() 并入。

TDD：provider 用 fake recognizer（注入）测 config 构建与结果映射；available 判定；缺失模型 → supports false with reason；集成测试 skipIf。

### Task 9: e2e（日历/星罐/抽题）

**Files:** Create `e2e/activity.spec.ts`。

流程：temp userData；用文本后端导入 3 个不同文本材料；记录页将 3 个材料分类为 lesson-1/lesson-2/pre-intro（通过 UI select）；仪表盘本周卡显示 2 课+1 pre；点重抽→集合变化或相同（断言仍 2+1）；日历页：热力图格含今日 active 格（识别计入）、Jar 区域存在（canvas 或静态降级容器 data-testid）、切换月份不崩溃；再次识别产生第 2 条活动→日历/积分刷新（切回仪表盘断言点数=2）。断言全部 poll-based；回归 typecheck/unit/build/e2e×3 specs ×2。

### Task 10: 收尾回归 + 文档

最终回归全套（含 test:whisper 一次）；README（根）补「scripts/fetch-models 可用 id 与目录约定、设置页模型管理说明」；更新 dashboard 欢迎语统计口径注记（i18n）。

---

## 自检

- Spec 覆盖：M6（日历/积分/星罐/本周抽题）+ M7（sherpa 质量层/模型管理器）；Plan 3 终审 Important#1（T6 清偿）与 Important#2（打包清单已在 spec 追记，Plan 5 负责）；分类枚举升级（Plan 3 minor#7）在本计划 T2 清偿；SAPI `[?]` 标记与 TTS 参数仍延后（在 Plan 5 polish 记录，不属本计划）。
- 类型一致性：`ActivitySummary`/`WeekSet`/`MaterialCategory` 在 T1/T2 定义、T3–T9 消费；`nextStarEvents` T5 单点；worker 协议 T6 单点。
- Ruling 预案：R1 星罐 WebGL 不可用→静态降级；R2 sherpa-asr 无词级→整段+内插+UI 注记；R3 抽题材料不足→缺口展示不抛错；R4 paraformer 体积过大→catalog 标记 optional 不阻塞。
