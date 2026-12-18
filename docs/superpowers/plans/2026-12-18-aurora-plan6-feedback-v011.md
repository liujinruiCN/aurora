# Aurora 计划 6：用户反馈修复批次（v0.1.1）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复首装体验与十个实机 issue：品牌图标（安装包/窗口/侧栏）、标题栏按钮主题适配、识别粒度默认自然句（词级为可选）、说话人分离、删除记录可选连带文件、存储目录迁移、清除缓存、收藏夹式分类管理、新手向导；产出 v0.1.1 安装包。

**Spec:** 设计文档 + 用户反馈（本计划即需求源）。既有基线：485+1skip、e2e 5、安装包流程可用。

## Global Constraints
- 沿用全部工程约束（i18n 对等、令牌、参数数组、`!app.isPackaged` 钩子守卫、SDD 流程）。
- 版本号升至 0.1.1；`resources/branding/app-icon.svg` 为图标唯一源（sharp→png/ico 构建）。
- 数据兼容：`RecordEntry.outputs?` 与 `TranscriptSegment.speaker?` 均为可选增量；旧 index/transcript 读取不受影响。
- e2e 全新 userData 会触发新手向导：所有既有 spec 须在首窗后关闭向导再断言；向导消失须可订阅（settings store）。

---

### Task 1: 品牌资产落地（图标全家桶 + 侧栏 Logo）
- `scripts/build-icon.mjs`：sharp 从 `resources/branding/app-icon.svg` 渲染 512 png（`resources/branding/app-icon.png`）+ 多尺寸 ico（16/24/32/48/64/128/256 → `build/icon.ico`，png-to-ico）；npm script `build:icon`。
- electron-builder.yml：`win.icon: build/icon.ico`；extraResources 增 `branding/`（app-icon.png）；BrowserWindow `icon`（dev 指向 resources/branding/app-icon.png，packaged 指向 resources/branding/app-icon.png via resourcesPath）。
- 侧栏 Logo：`sidebar.tsx` 用 `<img src=app-icon.png>`（28px，圆角）替换字母 A 瓷砖；onboarding 与设置关于区复用。
- 测试：build-icon 脚本产物断言（ico>10KB、png 512）；sidebar 渲染 img；verify-package 静态检查增 ico/png/exe 图标存在（exe 图标通过 file 或资源存在断言）。
- Commit `feat: ship aurora brand icon across app and installer`.

### Task 2: 标题栏按钮主题适配（issue #1）
- 新 IPC `window:theme { mode: 'dark'|'light' }`（preload `windowApi.setTheme`）；main 校验枚举 → 对每个窗口 `win.setTitleBarOverlay({ color, symbolColor, height: 40 })`（dark: #0B0C12/#E7E9EE；light: #F4F5FA/#14161F）并 `win.setBackgroundColor`。
- 渲染层：theme.ts `applyTheme` 末尾调用 `window.aurora.windowApi.setTheme(mode)`（守卫 try/catch，jsdom 可无）；hydrate/setTheme 自动生效。
- 测试：applyTheme 调 IPC（mock）；main handler 校验表；store 集成不回归。
- Commit `feat: adapt native caption buttons to theme`.

### Task 3: 【#8 严重】识别粒度修复：默认自然句，词级可选
- whisper-cli.ts：**移除 `-ml 1 -sow`**；默认让 whisper 自然断句（段=自然句），`-ojf` token 时间戳在段内合并为词（已有 mergeTokens 逻辑按段内 tokens 重组 words）。
- `RecognitionOptions.wordSplit?: boolean`（默认 false）；true 时 post-process：每词拆成一段（旧行为），实现于 provider 返回后（或传 `-ml 1 -sow`，二选一，实现时注明）。
- UI：参数面板新增开关 `opt-wordlevel`「词级切分（每词一段）」默认关 + hint「关闭时按自然句成段，仅词级高亮需要时间戳不要求逐词成段」；i18n zh/en。
- 测试：fixture 单段多 token → 默认为 1 个自然段且段内 words>1；wordSplit=true → words 数=段数；provider 参数断言不含 -ml/-sow；真实 whisper IT 更新（sine 断言不回归）。
- Commit `fix: default to natural sentence segmentation with optional word split`.

### Task 4: 【#9】说话人分离（sherpa diarization）
- 模型：catalog+fetch-models 增 `diarize-seg`（`sherpa-onnx-pyannote-segmentation-3-0.tar.bz2` ~7MB，ghproxy→github）→ `diarize-seg/`；`speaker-embed`（`3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx` ~28MB，sherpa speaker-recognition release）→ `speaker-embed/`；执行下载。
- worker：`sherpa-asr-worker.mjs` 增 `diarize` 消息（OfflineSpeakerDiarization：segmentation 模型+embedding 模型+threshold 0.5,numClusters -1）→ turns；client `sherpaDiarize(wavPath)` 导出（懒 worker 复用）。
- RecognitionService：diarize 阶段（stt 成功后，若 options.diarize 且模型就绪）→ `assignSpeakers(doc, turns)` 纯函数（段与 turn 时间重叠最大者获胜，speaker 从 1 起）→ `TranscriptSegment.speaker?: number`；writers srt/vtt 在段文本前加 `[说话人 N] `（speaker 存在时）；UI result-panel 段行显示说话人 chip；params `opt-diarize` 启用条件=模型就绪（engines IPC 增 `diarization:{available,reason}`）。
- 测试：assignSpeakers 矩阵；writer 前缀；worker fake 协议+真 IT skipIf；toggle 可用性；下载执行并真 diarize 一次（双说话人音频若无样本，用两段 TTS/SAPI 合成拼接 wav 生成真 IT 夹具，断言 ≥2 说话人）。
- Commit `feat: local speaker diarization with speaker-tagged transcripts`.

### Task 5: 【#2】删除记录可选连带文件
- `RecordEntry.outputs?: string[]`（registerResult 接收 outputs 持久化）；`library:removeRecord {recordId, deleteFiles}`：删 transcript；deleteFiles→逐个 output exists→unlink；返回 {removedFiles:number}。
- UI：记录页删除两步改确认卡（含 checkbox「同时删除本地导出文件（n 个）」默认不勾）。
- 测试：库层（有/无 files 两态）；IPC 校验；页面确认流+勾选传递。
- Commit `feat: optional export cleanup when deleting records`.

### Task 6: 【#3】存储目录迁移
- settings.storage.modelsDir/exportsDir 生效：main 启动解析 `settings.storage?.modelsDir ?? join(userData,'aurora','models')`（exports 同理）。
- IPC `settings:migrate { kind:'models'|'exports' }`：dialog 选目标（必须为空目录或不存在）→ 递归 copy → 写 settings → 返回 needRestart:true；同路径/非空目标拒绝。
- UI：设置存储卡每行加「迁移」按钮（确认卡：说明重启生效）。
- 测试：copyDir 递归、非空拒绝、setting 持久化、启动解析（env 覆盖测）。
- Commit `feat: migrate storage directories from settings`.

### Task 7: 【#10】清除缓存
- IPC `cache:stat` → {ttsBytes, recognitionBytes, totalBytes}（`userData/aurora/cache` 两子目录）；`cache:clear` → 删除两子目录内容并重建，返回 freedBytes。
- 设置存储卡增缓存行（大小显示 + 清除按钮 + 两步确认）→ toast「已释放 X MB」。
- 测试：tmp 目录 stat/clear/freed；IPC 校验；页面交互。
- Commit `feat: add cache stats and one-click cleanup`.

### Task 8: 【#7】收藏夹式分类管理界面
- 记录页顶部 tabs：列表 | 分类管理。分类管理：左侧分类栏（16 类含未分类，count 徽标），右侧材料卡片网格（auto-fill minmax 220px；封面=渐变+星形占位 16:9；标题/记录数/分类 chip；多选复选框）；顶部操作条「已选 n 项 → 移动到 [分类下拉] → 应用」。
- 数据：materials+records 聚合（复用 library:list）；移动=setCategory 批量。
- 测试：分组计数、筛选、多选移动调用、空态。
- Commit `feat: add collection-style category manager`.

### Task 9: 【#4】新手向导
- `components/onboarding/onboarding.tsx`：全屏磨砂遮罩卡片，6 步（欢迎→识别→提词器→日历/星罐→记录分类→设置/模型），步骤圆点、上一步/下一步/跳过、「开始使用」；完成写 `settings.onboardingDone=true`。
- 触发：hydrate 后 settings.onboardingDone !== true → 显示；订阅 store（e2e 通过 patch 后自动消失）。
- e2e 适配：所有既有 spec 首窗后 `evaluate(window.aurora.settings.patch({onboardingDone:true}))` + 断言 overlay 消失（helper 复用）；journey 增：全新 profile 首启见向导→下一步×N→完成→不再出现（通过 patch 前先断言 overlay 存在）。
- 测试：步骤状态机、完成写 settings、跳过写。
- Commit `feat: add first-run onboarding tour`.

### Task 10: v0.1.1 发布制品
- version 0.1.1；README changelog；全回归：typecheck、unit、test:whisper、build、e2e（全部 spec 适配向导）×2、`npm run dist`（新图标）、verify-package（静态+探针，新增图标检查）、打包探针复用。
- Commit `chore: release v0.1.1`.
