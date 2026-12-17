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
| `npm run test:e2e` | `build` + Playwright 端到端（smoke / teleprompter / recognize / activity 四个 spec；需 `resources/bin` 已有 ffmpeg/ffprobe） |

## 资产脚本

二进制与模型不入库（见 `.gitignore`），用脚本按需获取：

- `node scripts/fetch-bins.mjs` — 安装 `resources/bin/`：ffmpeg/ffprobe（Jellyfin ffmpeg 8.1.3 clang-gpl）与 whisper-cli（whisper.cpp v1.9.1，整包解压到 `whisper/`）；已存在的段落自动跳过。
- `node scripts/fetch-models.mjs <id>` — 下载开发用模型到 `resources/models/`（打包版模型目录为 `userData/aurora/models`）。可用 id：
  - `whisper-base` — ggml-base.bin（约 148MB），whisper.cpp 默认识别模型。
  - `ocr-lang-eng` / `ocr-lang-chi_sim` — Tesseract tessdata_fast 语言包，落入 `tessdata/`。
  - `vits-zh`（约 121MB）/ `vits-en`（约 63MB）— 单文件 VITS ONNX 下载项（设置页可管理）。注意：sherpa TTS 运行时按目录探测 `tts-zh/`（或 `tts-sherpa/`，目录内需 `*.onnx` 与 `tokens.txt`），仅下载单文件不会激活 sherpa TTS，`tts-zh/` 需手动放置 VITS 目录（如 `vits-melo-tts-zh_en` 解压内容）；`vits-en` 目前没有运行时接线，英文合成走 `tts-zh` 双语模型或 SAPI 回退。
  - `sensevoice` — SenseVoice 多语言（zh/en/ja/ko/yue）质量 ASR，归档约 1GB，解包到 `sensevoice/`（需 `*.onnx` + `tokens.txt` 才算激活）。
  - `paraformer-zh` — 可选（归档约 950MB），默认不下载，需要时显式指定。
- sha256 首次下载成功后学习并写入 `resources/models/.hashes.json`，后续下载按该值校验；OCR 语言包只由脚本管理，不出现在设置页模型列表。

## 目录约定

```text
resources/bin/         # 原生二进制（fetch-bins）：ffmpeg.exe / ffprobe.exe / whisper/（仅 README 入库）
resources/models/      # 开发用模型（fetch-models）：ggml-base.bin、tessdata/、sensevoice/、paraformer-zh/、.hashes.json；tts-zh/ 为手动放置的 sherpa VITS 目录
<userData>/            # Electron userData（Windows 默认 %APPDATA%/aurora）
├─ aurora/
│  ├─ settings.json    # 主题 / 语言等持久设置
│  ├─ library/
│  │  ├─ records/index.json + records/transcripts/<id>.json   # 材料与识别记录
│  │  └─ weekly.json   # 本周抽题结果
│  ├─ records/practice.json   # 提词器练习记录（积分来源之一）
│  ├─ exports/         # 识别导出（txt/md/srt/vtt/json/csv）
│  └─ models/          # 仅打包版使用（dev 走 resources/models）
└─ cache/              # whisper / recognition / tts 临时产物（可随时清空）
```

## 设置页模型管理

设置 → 模型管理列出 catalog 的五个模型（whisper-base、vits-zh、vits-en、sensevoice、paraformer-zh），每行显示名称、类型、实际/期望大小与「已安装 / 未安装（可选）」状态：

- 未安装：可「下载」（主进程广播进度，结束 toast 提示）或从本地文件「导入」；
- 已安装：可「删除」（行内二次确认，不弹系统框）。

OCR 语言包（`tessdata/`）与 TTS 语音目录（`tts-zh/`、`tts-sherpa/`）由对应引擎按目录探测加载，不在此列表管理（页面底部有脚注说明）。存储卡可查看并打开模型 / 导出 / 用户数据三个目录。

## 已知限制

- sherpa ASR（SenseVoice / Paraformer）在主进程主线程同步解码：长音频识别期间界面可能卡顿；移入 worker 列为后续计划（R7）。
- 不支持 WASAPI 独占「位完美」输出：采用共享模式 + SoXR 高质量重采样（设计上的非目标）。
- e2e 依赖 `resources/bin` 中已获取的 ffmpeg/ffprobe（teleprompter spec 现场用 ffmpeg 生成测试 wav，播放前探测依赖 ffprobe）；whisper 真实 IT 依赖 whisper-cli 与 ggml-base.bin，缺失时相应用例跳过或失败。
