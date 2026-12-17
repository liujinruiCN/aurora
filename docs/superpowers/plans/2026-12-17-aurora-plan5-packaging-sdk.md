# Aurora 计划 5：媒体工具箱 + 模块 SDK 文档 + 打包验收（M8+M9）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 收束 v1：媒体工具箱、面向用户的模块开发文档与脚手架、清偿全部发布阻断项（VITS 语音包接线、打包模型种子、sherpa ASR worker 化），产出 NSIS x64 安装包并完成打包态验收。

**Architecture:** 均沿用既有模式：主进程服务 + 类型化 IPC + 运行时激活；打包用 electron-builder（NSIS），extraResources 分发 bin 与模型种子，asarUnpack 原生模块与 worker 脚本；首次启动种子复制进 userData（不覆盖、尊重删除）。

**Spec:** `docs/superpowers/specs/2026-12-17-aurora-design.md`；及 Plan 4 终审发布的 Plan-5 清单（本计划 T3/T4/T5/T6 逐一兑现）。

## Global Constraints
- Windows x64；纯离线可用（安装后 whisper+OCR 立即可用；TTS SAPI 兜底，sherpa 语音包可下载）。
- 不发布不上传（打包产物仅本地）；测试钩子 `!app.isPackaged` 守卫在打包态必须无效。
- 既有 421+1skip、4 e2e 保持绿；新增代码 TDD；文案 zh/en 对等；令牌类颜色。

---

### Task 1: 媒体工具箱（转换 / 提取音轨 / 裁剪 / 响度标准化）
**Files:** `src/main/services/toolbox.ts`（ffmpeg 任务：convert(目标格式)/extractAudio/trim(start,end)/loudnorm(EBU R128 双 pass 简化单 pass)/probe 复用 MediaService）+ IPC（toolbox:run 任务型通道，存在性+后缀白名单校验，输出默认 `<源目录>/aurora-toolbox/<base>.<ext>`；进度事件 toolbox:progress）+ `modules/toolbox/page.tsx`（替换占位：选择文件（dialog any-media）→ 操作卡（4 种）→ 参数表 → 运行按钮 + 进度条 + 打开输出目录）+ i18n + tests（服务层用真 ffmpeg sine：convert wav→mp3 存在且可 probe、trim 时长≈区间、loudnorm 输出可解码；页面渲染与运行调用 mock；IPC 校验矩阵）。Commit `feat: add media toolbox module`.

### Task 2: 模块开发文档 + 脚手架
**Files:** `docs/modules-dev.md`（zh：模块 manifest 字段、路由/侧卡/图标注册、主进程 services + IPC 命名 `mod:<id>:*`、preload 白名单步骤、i18n 命名空间、测试与打包注意、完整 walk-through 示例「单词卡片模块」含代码）；`scripts/gen-module.mjs`（`npm run gen:module <id> -- --title 中英`：生成 modules/<id>/{manifest.ts,page.tsx}、注册表插入、locale 键骨架、test 骨架；幂等保护）+ package.json script + **示例模块 walk-through 对应的真实最小模块？不落地**（文档以纸面示例呈现，避免引入未需求功能）。tests：gen-module 在临时目录运行生成预期文件（脚本支持 --dir 注入）。Commit `docs: add module sdk guide and scaffold generator`.

### Task 3: 【阻断项 I1】TTS 语音包接线（MeloTTS zh+en 目录包）
**Files:** Modify `src/shared/models.ts`+`models.ts` catalog：移除 vits-zh/vits-en 单文件条目；新增 `tts-melo`（archive, kind 'tts-dir'，URL = ghproxy sherpa tts-models `vits-melo-tts-zh_en.tar.bz2`，提取到 `<modelsDir>/tts-zh/`，激活谓词同现有目录检测）；`scripts/fetch-models.mjs` 同步；`tts.ts pickProvider(language)`：zh 与 en 都优先 sherpa（Melo 中英混读），`isSherpaActive` 增加语言无关（同目录服务两语）；`tts-sherpa` sid/speed 沿用默认；model-manager UI 显示该条目（已下载于本机→present）；test：pickProvider 语言矩阵（zh/en→sherpa active 时选 sherpa；sapi 无 sherpa）、catalog 锁步测试更新、真合成 zh→en 各一条（skipIf 目录缺失）。Commit `feat: wire melotts voice pack for zh and en`.

### Task 4: 【阻断项 I2】打包模型种子 + 首次启动播种
**Files:** Create `src/main/services/seeder.ts`：`seedModels({ seedDir, modelsDir, marker })` —— 若 marker 缺失/版本旧：递归 copy-if-missing seedDir→modelsDir（不覆盖已有文件、不删除用户资产），写 `models/.seeded-v1`；失败回退不抛（app 可运行）。main/index.ts whenReady 调（seedDir：packaged → `process.resourcesPath/models-seed`，dev → 跳过（dev 用 resources/models））。electron-builder extraResources 后续 T6 引用。tests：copy-if-missing（目标已有文件不动）、marker 幂等、损坏 marker 重播种、源缺失静默返回。Commit `feat: seed bundled models on first packaged run`.

### Task 5: 【阻断项 R7】sherpa ASR worker 化
**Files:** 复用 TTS worker 协议模式：`providers/sherpa-asr-worker.mjs`（加载 sensevoice/paraformer recognizer 单例 + wav 解析（Buffer→Float32 流式以块复制）+ decode，transfer text 结果）；`sherpa-asr.ts` 改为 worker 客户端（注入 workerFactory，超时/崩溃→`sherpa-worker-failed`→RecognitionService 事件错误，不静默）；vite 插件把新 worker 一并 emit（复用 T6 插件路径列表）；test：fake worker 协议矩阵 + 真 worker IT（skipIf 模型缺失）；主线程零同步 decode（grep 断言不 import sherpa 于主路径）。Commit `feat: move sherpa asr decoding to worker`.
（连续同一 provider 多次识别复用 worker 单例；worker 崩溃后下次调用单次重启。）

### Task 6: 打包（electron-builder NSIS x64）+ 打包态验收
**Files:** package.json devDeps + `electron-builder.yml`（appId dev.aurora.app；productName Aurora；nsis x64 oneClick=false allowToChangeInstallationDirectory；files: out/**、package.json；extraResources: resources/bin→bin、resources/models→models-seed（仅 ggml-base.bin、tessdata/**；.hashes.json 不打包）；asarUnpack: node_modules/sherpa-onnx-node/**、node_modules/sherpa-onnx-win-x64/**、out/main/tts-sherpa-worker.mjs、out/main/sherpa-asr-worker.mjs）；scripts: `dist`、`dist:dir`；README 打包说明。
验收脚本 `scripts/verify-package.mjs`：构建后检查 win-unpacked 内 ffmpeg/whisper-cli/ggml-base/tessdata/worker 两枚/sherpa onnx unpacked 目录存在；随后启动 `win-unpacked/Aurora.exe --remote-debugging-port=9333` 探针：HTTP /json 出现页面、CDP 评估 dashboard 标题与 window.aurora 存在、测试钩子 envs（AURORA_USER_DATA 等）在打包态无效（app.getPath 不变+无副作用）→ 结束进程。**若沙箱/桌面限制导致打包应用无法启动**：BLOCKED 上报并附错误，不得伪造通过；退而记录 verify-package 的静态部件检查结果。
测试：先 `npm run build && npx electron-builder --dir`（win-unpacked 快速环），再最终 `npm run dist` 产出安装包（报告体积）；提交 dist 产物不入库（gitignore dist/ release/）。Commit `build: package aurora with electron-builder`.

### Task 7: 打磨批次（Plan4 终审 minor 清偿）
**Files:** calendar 月格显示点数（title+点数字样）、calendar Jar3D 与 dashboard 同步 visibility 冻结（共享 `usePageVisible` hook）、stats loading/error 在仪表盘与日历页面级提示（首次加载 skeleton + 错误行+重试按钮）、week-set-card 自动重抽条件（存储集合引用材料全缺失且池非空 → 自动 redraw 一次）、jar spawn 中刷新 pop（spawnRef 快照保留至动画结束）、reduced-motion 运行时监听（matchMedia change 订阅）；`dashboard.weekEmpty` 孤儿键清删；weekset.ts 注释更正。tests 同步（usePageVisible、自动重抽、点数标签）。Commit `fix: polish calendar stats and jar interactions`.

### Task 8: 全量最终验收 + 旅程走查 + 收尾
**Files:** `e2e/journey.spec.ts`（真实用户旅程串联：全新 userData → 识别稿→提词器→练习完成→积分/日历/星罐变化→记录重进→抽题；一条 spec 内串行，hermetic）；最终回归：typecheck、npm test（全量）、test:whisper、build、e2e（5 specs）×2、`npm run dist` + verify-package（静态+启动）；报告安装包体积与产物路径。
README 更新：安装包使用、已知限制（E2 变调、无位完美、paraformer optional、sherpa ASR 近似时间轴）。
Commit `test: add user journey e2e and finalize v1`.

---

## 自检
- Spec 覆盖：M8（工具箱、模块 SDK 文档）+ M9（打包与用户旅程）+ Plan4 终审清单 #1–#9 全数落入 T3–T7。
- Ruling 预案：S1 打包应用无法在沙箱桌面启动→静态部件验收+BLOCKED 记录（不伪造）；S2 tar 依赖系统 bsdtar→verify 脚本检查并 README 注明（Win10 1803+ 自带）；S3 worker-from-asar 若失败→asarUnpack worker 文件路径回退验证；S4 loudnorm 单 pass 可接受（文档注明）。
