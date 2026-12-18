# Aurora 计划 7：用户数据目录迁移（v0.1.2）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 设置→存储的「用户数据目录」支持迁移出系统盘：引入数据根指针（`<userData>/aurora/data-root.json`），迁移时复制整个数据根（settings/模型/记录库/导出/种子标记）与旧缓存到新位置，成功后写指针，重启生效；缓存今后归属数据根（`<dataRoot>/cache`）。

**Constraints:** 复制完成才写指针；目标必须不存在或为空且不在当前根内；失败清理本次创建的空目标；旧目录保留由用户自行删除（复制而非移动）；`!app.isPackaged` 钩子与既有守卫不变；e2e/单测基线（601+1skip、5 e2e）不回归。

### Task 1: 数据根解析（指针引导）
- `src/main/services/data-root.ts`：`resolveDataRoot(defaultRoot)` —— 读 `<defaultRoot>/data-root.json`（{version:1, path}）：
  - 无指针 → defaultRoot；指针 JSON 损坏 → defaultRoot + console.warn；指针目标不存在 → defaultRoot + console.warn（保留指针文件不动）。
  - 导出 `writeDataRootPointer(defaultRoot, target)`（tmp+rename 原子写）。
- main/index.ts：`defaultRoot = join(userData,'aurora')`；`dataRoot = resolveDataRoot(defaultRoot)`；一切既有路径改基（settings 文件、models、exports、library、practice）；`cacheDir = join(dataRoot,'cache')`（Ruling V1：缓存归属数据根）。
- `app:paths.userDataDir` 改为 resolved dataRoot（修正当前显示的是 Electron userData 的问题）；openDir 白名单同步。
- 测试：解析矩阵（无/坏/目标缺失/正常）、写指针原子性、cacheDir 新位置。

### Task 2: 迁移 kind=’dataRoot’ + UI
- `settings:migrate` 扩 kind `'dataRoot'`：守卫（同上 + 目标不得为 defaultRoot/cacheDir 的祖先/后代）；执行：fs.cp dataRoot→target（整树）→ 旧 `<userData>/cache` 若存在且 target/cache 为空则并入 → 成功后 `writeDataRootPointer(defaultRoot, target)` → {needRestart:true,target}；失败按既有策略清理本次创建的空目标。
- 设置存储卡「用户数据目录」行加迁移按钮（testid migrate-data）：确认文案强调「请先停止识别/播放；完成后需重启；旧目录不会被删除，可确认无误后手动清理」。
- 测试：copy 全树（含嵌套/大文件模拟）、legacy cache 并入、指针写入顺序（copy 成功后才有指针）、守卫组合、失败清理。

### Task 3: 集成与 e2e 适配
- 单测：migrate-dataRoot 后新实例 resolve 到目标（临时 userData 模拟二次启动）。
- e2e：现有 5 spec 不改（默认无指针路径不变）；新增 dev 冒烟（临时 profile 直接调 IPC 迁移到 tmp 目标→重启逻辑用单测覆盖，e2e 不重启进程）。
- 设置页测试：迁移按钮存在与确认流（mock）。

### Task 4: v0.1.2 发布
- version 0.1.2；README 更新记录 + 存储说明；全回归（typecheck/unit/test:whisper/build/e2e×2/dist/verify/probe）；产物报告。
