# Aurora（极光）

Aurora 是一个纯本地的英语口语练习工作台（Electron + React + TypeScript，Windows x64 优先）：把课程材料变成跟进音频的卡拉 OK 式提词稿，用本地识别（whisper.cpp / sherpa-onnx / OCR）完成转写，并用学习日历、积分与星星罐记录每日练习。

## 开发命令

需要 Node.js（开发机验证 v24）与 npm；首次先 `npm install`。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | electron-vite 开发模式启动 |
| `npm run build` | 构建主进程 / preload / 渲染进程到 `out/` |
| `npm run typecheck` | 三套 tsconfig（node / web / test）类型检查 |
| `npm test` | 单元与组件测试（vitest；whisper 真实 IT 默认 skip） |
| `npm run test:whisper` | whisper-cli 真实集成测试（需已获取 whisper 二进制与模型；缺失时用例内部跳过） |
| `npm run test:e2e` | `build` + Playwright 端到端（smoke / teleprompter / recognize / activity / journey 五个 spec；需 `resources/bin` 已有 ffmpeg/ffprobe） |
| `npm run dist:dir` | `build` + electron-builder 解包产物 → `release/win-unpacked/`（快速环，不出安装包） |
| `npm run dist` | `build` + electron-builder NSIS x64 安装包 → `release/` |
| `npm run verify:package` | 打包态验收（静态部件检查 + 启动 CDP 探针 + 真实 OCR 冒烟） |

## 资产脚本

二进制与模型不入库（见 `.gitignore`），用脚本按需获取：

- `node scripts/fetch-bins.mjs` — 安装 `resources/bin/`：ffmpeg/ffprobe（Jellyfin ffmpeg 8.1.3 clang-gpl）与 whisper-cli（whisper.cpp v1.9.1，整包解压到 `whisper/`）；已存在的段落自动跳过。
- `node scripts/fetch-models.mjs <id>` — 下载开发用模型到 `resources/models/`（打包版模型目录为 `userData/aurora/models`）。可用 id：
  - `whisper-base` — ggml-base.bin（约 148MB），whisper.cpp 默认识别模型。
  - `ocr-lang-eng` / `ocr-lang-chi_sim` — Tesseract tessdata_fast 语言包，落入 `tessdata/`。
  - `tts-melo` — MeloTTS 中英双语语音包（`vits-melo-tts-zh_en` 归档约 159MB），解包到 `tts-zh/`（目录内需 `*.onnx` + `tokens.txt` 才激活）；桌面 Electron 端因 N-API 限制固定使用 Windows SAPI（见已知限制 R8），该语音包保留给非 Electron 内核。
  - `sensevoice` — SenseVoice 多语言（zh/en/ja/ko/yue）质量 ASR，归档约 1GB，解包到 `sensevoice/`（需 `*.onnx` + `tokens.txt` 才算激活）。
  - `paraformer-zh` — 可选（归档约 950MB），默认不下载，需要时显式指定。
- sha256 首次下载成功后学习并写入 `resources/models/.hashes.json`，后续下载按该值校验；OCR 语言包只由脚本管理，不出现在设置页模型列表。

## 打包（Windows x64）

`npm run dist` 先用 electron-vite 构建，再由 electron-builder 产出 NSIS 安装包（appId `dev.aurora.app`，`oneClick=false` + 可选安装目录）：

- 安装与使用（安装包）：双击 `release/Aurora Setup 0.1.2.exe` → 选择安装目录（默认当前用户，无需管理员；安装目录本身可选非系统盘）→ 开始菜单 / 桌面快捷方式启动；首次启动自动播种随包模型，装完即离线可用 whisper 识别与 OCR（SenseVoice / MeloTTS / paraformer 在「设置 → 模型管理」按需下载）。
- 产物：安装包与解包目录都在 `release/`（`release/win-unpacked/` 为可运行目录，安装包为 `release/Aurora Setup 0.1.2.exe`）；均已 gitignore，不进仓库。
- 快速环：`npm run dist:dir` 只产出 `release/win-unpacked/`，适合迭代验收（不出安装包）。
- 打包态验收：`npm run verify:package`（`scripts/verify-package.mjs`）——
  - 静态检查 `win-unpacked`：`resources/bin`（ffmpeg/ffprobe/whisper-cli）、`resources/models-seed`（ggml-base.bin + tessdata 两语）、asarUnpack 的 sherpa worker 三件套与 sherpa-onnx 原生 `.node`/dll、tesseract.js/tesseract.js-core（worker + WASM），以及 app.asar 内的生产依赖；
  - 启动探针：`Aurora.exe --remote-debugging-port=9333` → HTTP `/json` 取 CDP，断言页面标题、`window.aurora`、仪表盘标题、`app.paths()`（**打包态忽略 `AURORA_USER_DATA` 测试钩子**），并用包内 ffmpeg 造图跑一次真实 OCR（tesseract worker 打包态实测）；30s 超时，结束 taskkill 整棵进程树；
  - 探针以真实 userData 跑一次（打包态不允许重定向 userData）：默认 `%APPDATA%/aurora`，若注册表 `HKCU\Software\Aurora\DataRoot` 已设置则随其迁移；本机无注册表值 → 行为同默认。首次触发播种并写入一条 OCR 记录，脚本不清理用户库；无桌面/沙箱无法启动时按 BLOCKED 报出静态结果（`--no-probe` 仅做静态检查）。
- 系统要求：Windows 10 1803+ x64（模型管理器解包 `.tar.bz2` 依赖系统 `tar`，Win10 1803 起内置 bsdtar）。
- 网络受限时构建：Electron 本体直接取 `node_modules/electron/dist`（`electronDist`，不重新下载）；winCodeSign/NSIS 资源可设 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/` 走镜像。
- 随包资产与首次启动：`resources/bin` 全部随包；`resources/models` 只播 **ggml-base.bin + tessdata/** 最小集到 `resources/models-seed`（`.hashes.json` 与 sensevoice/tts-zh 大件不随包）。首次启动主进程 copy-if-missing 播种到用户数据模型目录（默认 `%APPDATA%/aurora/aurora/models`，迁移后为 `<DataRoot>/aurora/models`；不覆盖已有文件；`.seeded-v1` marker 后不再重播，尊重用户删除）→ 装完即离线可用 whisper 与 OCR；SenseVoice / MeloTTS 语音包 / paraformer 由「设置 → 模型管理」下载。
- 卸载（NSIS）**不清**用户数据（默认 `%APPDATA%/aurora`；迁移后在注册表记录的自定义位置），材料库/练习记录/设置/已下载模型均保留；彻底重置需手动删除数据目录并清除 `HKCU\Software\Aurora` 注册表值。
- 品牌图标：`resources/branding/app-icon.svg` 为唯一源，`npm run build:icon` 生成 `build/icon.ico`（16–256 多尺寸，安装包/exe/窗口）、`resources/branding/app-icon.png`（512，extraResources `branding/`，BrowserWindow 图标）与 `src/renderer/src/assets/app-icon.png`（侧栏 Logo，vite import）——三份生成物入库保证构建确定性。产物未签名（本地分发用）。

## 目录约定

```text
resources/bin/         # 原生二进制（fetch-bins）：ffmpeg.exe / ffprobe.exe / whisper/（仅 README 入库）
resources/models/      # 开发用模型（fetch-models）：ggml-base.bin、tessdata/、sensevoice/、paraformer-zh/、tts-zh/（MeloTTS 语音包）、.hashes.json
<userData>/            # Electron userData（Windows 默认 %APPDATA%/aurora，可整体迁移；位置记录于 HKCU\Software\Aurora）
├─ aurora/
│  ├─ settings.json    # 主题 / 语言等持久设置
│  ├─ library/
│  │  ├─ records/index.json + records/transcripts/<id>.json   # 材料与识别记录
│  │  └─ weekly.json   # 本周抽题结果
│  ├─ records/practice.json   # 提词器练习记录（积分来源之一）
│  ├─ exports/         # 识别导出（txt/md/srt/vtt/json/csv）
│  ├─ models/          # 仅打包版使用（dev 走 resources/models）
│  └─ cache/           # whisper / recognition / tts 临时产物（可随时清空；归属数据根，随迁移走）
```

## 设置页模型管理

设置 → 模型管理列出 catalog 的六个模型（whisper-base、tts-melo、sensevoice、paraformer-zh（可选）、diarize-seg、speaker-embed；后两者为说话人分离模型，合计约 35MB），每行显示名称、类型、实际/期望大小与「已安装 / 未安装（可选）」状态（`tts-melo` 为 MeloTTS 中英语音包，下载后解包到 `tts-zh/`，本机已有该目录时直接显示「已安装」）：

- 未安装：可「下载」（主进程广播进度，结束 toast 提示）或从本地文件「导入」；
- 已安装：可「删除」（行内二次确认，不弹系统框）。

OCR 语言包（`tessdata/`）不在此列表管理；TTS 语音包以 `tts-melo` 归档条目管理（解包到 `tts-zh/`，`tts-sherpa/` 为手动备用目录），作为未来内核的语音资源保留（桌面端固定系统语音，见已知限制）。存储卡可查看并打开模型 / 导出 / 用户数据三个目录，支持把模型目录、导出目录与**用户数据目录**「迁移」到自定义位置（重启生效）：

- 用户数据目录迁移为整树复制（设置 / 模型 / 记录 / 导出 / 缓存一并带走）：复制并抽查成功后才在注册表 `HKCU\Software\Aurora` 记录新位置（`DataRoot`），重启生效；默认位置（`%APPDATA%/aurora`）不留任何文件。
- 重启后旧目录自动清理（`CleanupOld` 注册表记录 → `rmdir`）；清理成功后才移除记录，失败保留记录并在下次启动自动重试。
- 缓存并入数据根：TTS / 识别临时产物统一落到 `<userData>/aurora/cache`，随用户数据迁移整体走；存储卡可查看与一键清除。
- 应用安装目录本身可在安装时选择非系统盘（NSIS 可选安装目录），安装位置与用户数据位置互不绑定。

## 已知限制

- 播放引擎选择：容器/编码在 E1 白名单（mp3/wav/flac/ogg/opus/m4a/mp4/webm/mov/aac 且 Chromium 可解码）时走 HTMLMediaElement（E1，倍速保持不变调）；ape/wma/mkv/avi 等白名单外或未知编码回退 E2 PCM 变调速（SoXR 重采样）——E2 倍速播放会**变调**（无音高保持），提词器标题旁显示引擎提示徽标。
- TTS 引擎（Ruling R8）：Electron 的 N-API 禁止 `napi_create_external_arraybuffer`，sherpa-onnx 的合成调用在 Electron 运行时必然失败，因此桌面端 TTS 固定使用 Windows 系统语音（SAPI）；sherpa MeloTTS 语音包与 worker 管线保留给非 Electron 内核/未来替代实现（node 侧测试与真实合成 IT 仍覆盖）。设置页模型管理中的 `tts-melo` 条目因此只影响非 Electron 场景，桌面端音色取决于系统中文/英文语音。
- sherpa ASR（SenseVoice / Paraformer）不输出精确词级时间：段落/词级时间轴为按段近似分配（近似对齐），卡拉 OK 高亮据此近似渲染，可用舞台词编辑微调词边界。
- sherpa ASR 解码已在 worker 线程执行（`sherpa-asr-worker.mjs`，主线程只做 IPC/结果转发，不再同步推理）；单次识别超时上限 120s，超时或 worker 崩溃按错误上报（不静默），超长音频建议先用媒体工具箱裁剪。
- `paraformer-zh` 为可选引擎（归档约 950MB，默认不随包、不自动下载）：需在设置页「模型管理」下载或 `fetch-models.mjs paraformer-zh` 获取；未安装时识别页引擎下拉项禁用并提示原因。
- 不支持 WASAPI 独占「位完美」输出：采用共享模式 + SoXR 高质量重采样（设计上的非目标）。
- e2e 依赖 `resources/bin` 中已获取的 ffmpeg/ffprobe（teleprompter / journey spec 现场用 ffmpeg 生成测试 wav，播放前探测依赖 ffprobe）；whisper 真实 IT 依赖 whisper-cli 与 ggml-base.bin，缺失时相应用例跳过或失败。

## 更新记录

### v0.1.2

- 用户数据目录整体迁移：设置 → 存储将全部数据（设置/模型/记录/导出/缓存）复制到自定义位置，成功后在注册表 `HKCU\Software\Aurora` 记录新位置（`DataRoot`），重启生效；默认位置不留任何文件。
- 重启后自动清理旧目录（`CleanupOld` 记录 → `rmdir`）：清理成功后才移除记录，失败保留记录并在下次启动重试。
- 缓存并入数据根：TTS / 识别临时产物统一落在 `<userData>/aurora/cache`，随用户数据迁移整体走。

### v0.1.1

- 品牌图标与安装包图标：Aurora 纸星图标贯通 exe / 安装包 / 窗口 / 侧栏 Logo。
- 标题栏按钮明暗主题适配：原生最小化/最大化/关闭按钮随主题切换配色。
- 识别分段：默认按自然句成段，新增「词级切分」开关（每词一段）供卡拉 OK 精细逐词使用。
- 说话人分离：本地 sherpa diarization，模型约 35MB；就绪后识别默认开启，转写带说话人标记。
- 删除记录可勾选「同时删除本地导出文件」：连带清理导出与识别文稿。
- 存储目录迁移：设置页可将模型 / 导出目录复制迁移到新位置（重启后生效）。
- 设置新增「清除缓存」：一键清理 TTS 与识别的临时缓存并显示占用。
- 记录页收藏夹式分类管理：按分类浏览材料卡，可多选批量移动分类。
- 首启新手向导：6 步引导（识别 / 提词器 / 日历 / 分类 / 设置），可跳过。
- 打包验收覆盖品牌图标：`verify:package` 静态检查品牌资产，打包探针兼容首启向导。
