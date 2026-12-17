# Aurora 极光 — 设计文档

日期：2026-12-17
状态：待批准
作者：Qoder × 用户

## 1. 背景与意图

用户是英语口语课学生。老师每周布置「一对一预表演」：从 1–10 课随机抽两篇背诵，另从四篇 pre（自我介绍、童年、交通、ideal house）随机抽一篇。用户需要一个**私人练习工作台**，把「准备好素材 → 把材料变成可跟读的提词稿 → 跟着音频做卡拉 OK 式练习 → 每天坚持练习得到正反馈」这条链路产品化。

产品名：**Aurora（极光）**。桌面优先（Windows x64），架构上为后续 Android 版预留共享核心层。界面中英双语可切换，默认中文。

## 2. 目标（v1 全部交付）

1. **模块化 Dashboard 首页**：Linear 风格（大面积暗色/亮色、渐变、纤细描边、模糊、液态玻璃、动态流光、磨砂质感）；模块卡片、最近活动、学习统计、迷你日历、迷你星罐。
2. **提词器模块**：
   - 主页面即播放器：播放/暂停/±5s/进度条/音量；倍速 0.5–2.0x（浏览器支持格式下保持音高不变）。
   - 字号缩放、行距、边距；卡拉 OK（逐词高亮）/ 逐行 / 滚动（可调速度、手动滚轮临时接管）三种显示模式。
   - 手动校正：全局偏移校准、逐词重新计时、文本编辑（编辑后按启发式重新分配时间）。
   - 导入 SRT / VTT / JSON（Aurora schema）；导出同名格式。
   - 音乐播放器级兼容：mp3/wav/flac/ape/alac(m4a)/aac/ogg/opus/wma/aiff/dsf/dff；HIRES（高采样率/位深）走高质量解码与重采样路径（ffmpeg + soxr，保留源采样率直至设备重采样）。
   - **纯文字材料练习闭环**：手写稿导入 / OCR 结果 / 任意文本 → 本地 TTS（sherpa-onnx VITS，中英模型）合成音频 + 词级时间戳 → 与真实录音完全一致地进入卡拉 OK 提词链路。
3. **STT/ASR 本地工作台模块**：
   - 拖拽区（带向下箭头下载动效图标）+ 点击选择；支持音频/视频/图片/文本。
   - 识别参数：引擎（下拉多模型，自带 whisper.cpp base；其余在模型管理器下载或手动导入）、语言、输出格式（txt/md/srt/vtt/json/csv 及「全部」）、后端（自动 / 转写文本 / STT/ASR / OCR）、说话人分离、时间戳、不确定内容标识；标点恢复与文本规范化（数字/日期/货币等）。
   - 识别结果界面：分段/逐词编辑（改字、合并、拆分、重打时间戳）、试听联动；底部「送入提词器播放」。
   - 每次识别成功 → Toast「已收录入识别记录」。
   - 识别记录页：一键重新进入提词器（不重复拖拽）；按文本指纹去重——再次识别到相同文本不产生重复稿，但记录一条新活动。
   - 学习日历（GitHub 活跃热力图）+ 学习积分（每成功识别一次 +1，**提词器完成一次跟播练习也 +1**，双维度统计合并展示）。
   - 3D 折纸星星玻璃罐：每积分一颗折纸星落入玻璃罐，带倾倒落罐动效、摇动、里程碑闪光。
4. **本周任务模块（抽题 + 练习集）**：材料按「L1–L10 课文 / Pre ×4（自我介绍、童年、交通、ideal house）/ 其它」分类；Dashboard「本周任务」卡片一键随机抽 2 篇课文 + 1 篇 pre，记录当周抽题结果，点击直接进入对应提词器/识别流程；支持重抽与历史周回看。
5. **媒体工具箱模块（轻量）**：ffmpeg 能力外化——格式转换、提取音轨、裁剪片段、响度标准化（EBU R128），以对话框形式呈现，不做时间线编辑器。
6. **模块 SDK 与开发文档**：仓库内模块注册表 + 类型化 IPC + 脚手架脚本 `gen:module` + 中文开发文档（含示例模块 walkthrough），用户以后可自行编写模块；引擎同样可插拔（Provider 接口）。
7. **设置**：主题（暗/亮/跟随系统）、语言（中/英）、模型管理、存储位置、日志。

## 3. 非目标（v1 不做）

- 不做云端/在线 API 识别；纯本地离线。
- 不做实时麦克风流式识别（Provider 接口预留；录音练习模块后续可加）。
- 不做账号/云同步；不做 Android 代码（但核心逻辑放共享包）。
- 不做 WASAPI 独占位完美输出（Electron/WebAudio 无法保证独占；以高质量共享模式+SoXR 替代，独占作为未来 Provider 方向记录在案）。
- 不做动态第三方插件加载（外部 JS 注入）；模块 == 仓库内代码 + 文档 + 脚手架。

**Anti-goals**：不能因「播放器/ffmpeg 全家桶」的野心稀释核心链路——一切功能服务于「练口语」。

## 4. 方案比较与选型

- **A 零编译依赖派**：Electron + 外部二进制（ffmpeg/whisper.cpp CLI）+ WASM OCR + JSON 存储。打包最稳，无 C++ 工具链依赖。
- **B 原生绑定派**：sherpa-onnx-node/better-sqlite3 等全部编进进程。性能好但 electron-rebuild 依赖本机 VS Build Tools，升级易碎。
- **C Python 侧车派**：faster-whisper + PaddleOCR 本地服务。质量上限高但安装包巨大、强绑 Python 环境。

**用户裁定：质量至上，要质量上限高且可持续拓展。**
**选定：A 为骨架 + 精选质量层（A+ 混合）**：
- 骨架保持 A 的全部稳定性（重活全部外部二进制，主进程零 node-gyp）。
- 质量层引入 `sherpa-onnx-node`（**N-API 预编译二进制，无需本机编译**）：提供 SenseVoice 高精度中英引擎、Silero VAD、ct-punc 标点模型、说话人分离模型、**TTS（VITS）**；在 Electron 中 ABI 稳定（N-API）。
- 一切引擎走统一 `RecognitionProvider` 接口（另有 `TtsProvider`）：whisper.cpp 为默认 Provider；sherpa-onnx 为质量 Provider；未来 faster-whisper/Python 侧车/任何新引擎 = 新增一个 Provider，不动核心（可持续拓展）。
- 质量降级策略：若 sherpa 预编译在当前环境不可用，应用照常运行（仅 whisper.cpp + 规则标点 + 无 TTS），设置页给出说明。

**目标硬件实测（2026-12-17，开发机即目标机）**：AMD Ryzen 5 5500U（6C/12T）+ 约 8GB 可用内存 + 无 NVIDIA 独显 → 纯 CPU 推理。质量/速度包线：whisper.cpp base 内置为开箱默认；`small`/`medium` 列为可下载选项；sherpa SenseVoice 在 CPU 上速度与中英精度俱佳，作为「质量引擎」默认推荐；长音频经 VAD 分段并行 + 进度/ETA 展示。**模型托管实测**：huggingface.co 不可达；hf-mirror.com、ModelScope、GitHub 均可达 → 模型下载走镜像源 + 断点续传 + sha256 校验 + 手动导入兜底；ffmpeg 与 whisper base 模型打进安装包，装完即离线可用。

## 5. 技术架构

### 5.1 技术栈
electron-vite + Electron 最新稳定版 + React 18 + TypeScript；Tailwind CSS + 自定义设计令牌（CSS 变量三层：primitive/semantic/component）；Radix UI 原语；Framer Motion（界面动效）；@react-three/fiber + drei（3D 星罐）；Phosphor Icons（与参考设计一致）；i18next（中/英）；zustand（渲染层状态）；react-router（Memory Router）；vitest（单元）+ Playwright（Electron 冒烟）。

### 5.2 进程与服务
contextIsolation 开、nodeIntegration 关、preload contextBridge 暴露类型化 IPC SDK（`window.aurora`）。
主进程服务：
- `MediaService`：ffprobe 元数据、ffmpeg 解码（PCM pipe / 临时 WAV）、波形峰值抽取、工具箱任务（转码/提取/裁剪/响度）。
- `RecognitionService`：任务队列、Provider 调度、VAD 切分、标点与规范化后处理、多格式输出写入、指纹去重、失败重试。
- `ModelManager`：精选模型目录（含外链下载/说明）、断点下载、校验和、手动导入、删除。
- `LibraryService`：识别记录、每日活动、积分、日历聚合、星罐发放序列。
- `SettingsService`：偏好、主题、语言、路径。
- 二进制解析：dev 用 `resources/bin`，prod 用 `extraResources`；启动时自检版本。

### 5.3 播放引擎（质量核心）
双引擎，统一 `PlaybackClock` 时钟抽象（对上层暴露 position/duration/rate，事件化）：
- **E1 MediaElement 引擎**（默认，Chromium 支持格式）：`<audio>/<video>` + MediaElementSource → WebAudio（Analyser 波形）；原生 `preservesPitch` 倍速不变调；媒体键支持。
- **E2 PCM 引擎**（异域格式：APE/DSD/WMA/部分 ALAC 等）：ffmpeg → f32le PCM 管道（按需 -ss 分段）→ AudioWorklet 环形缓冲播放；源采样率保留，必要时 soxr 高质量重采样；倍速通过重采样实现（音高会变，UI 明确提示）。
- HIRES 路径：解码用 ffmpeg 最高精度（f64 内部计算、输出 f32）；设备采样率差异时 soxr precision=33；可选 ReplayGain/EBU R128 增益分析。
- 视频文件：视频轨由 `<video>`（静音）渲染，音轨按 E1/E2 走主时钟，漂移 >50ms 时校正；Chromium 不支持的编码提示「可后台转码为标准编码」。

### 5.4 提词器引擎
- 文档模型：`TranscriptDoc { segments[{text, start, end, words[{text,start,end,conf?}]}], language, meta }` + `DisplayPrefs`。
- 跟踪：二分查找当前词；全局 `offsetMs` 校准；手动重计时工具条（点词即锚定，微调 ±10/±50ms）。
- 三种模式渲染同一时钟：Karaoke（当前词渐变高亮+已完成词填充）、Line（当前行放大居中，行内卡拉 OK 进度）、Scroll（播放头居中自动滚动，速度 px/s 可调，滚轮临时接管 3s 后回归）。
- 文本编辑：改字保持该词时间；合并/拆分按字数比例分配。
- 导入解析器：SRT/VTT（行级时间；无词级时间时按字数比例内插生成伪词级，卡拉 OK 仍可用）/ Aurora JSON（完整词级）。
- 大字号舞台视图（专注模式，隐藏一切 chrome）。

### 5.5 识别管线
1. 探测（ffprobe）：媒体类型/时长/流信息；文本文件直接解析；图片走 OCR。
2. 预处理：视频/长音频 → 抽取 16k mono WAV；长音频经 Silero VAD（sherpa 可用时）切段并行识别；否则按静音启发式。
3. 识别 Provider（接口统一）：whisper.cpp CLI（`-ojf` 全量 token 时间戳，合并为词级；`logprob` 生成不确定标记）；sherpa-onnx（SenseVoice/Paraformer，标点模型；说话人分离仅此处支持）。
4. 后处理：标点恢复（sherpa ct-punc 或规则）、文本规范化（数字/日期/货币/缩写，可配置）、不确定词标注（UI 高亮 + txt 中 `[?]`）。
5. 输出：txt/md/srt/vtt/json/csv（可全选）；落盘 + 记录。
6. 指纹：`sha256(规范化文本)` 去重——同指纹不新增「材料稿」，但新增「活动记录」；记录页可见全部识别历史。
7. **TTS 管线（纯文字材料）**：文本/OCR 结果 → 分句 → sherpa-onnx VITS 合成（中/英模型可选音色）→ 拼接音频 + 由句时长生成的词级伪时间戳（按字数比例内插）→ 输出为一条「合成材料」记录，可一键送入提词器；合成参数（音色/语速）可调。

**材料身份与媒体保留（builder check 裁定）**：
- `Material` 主键 = `textFingerprint`；每次识别各自持有**独立的时间轴快照**（词级时间戳属于该次识别的媒体，互不覆盖）；`Material.activeRecordId` 指向最近一次成功记录，记录页「一键重新进入」打开该快照。
- 提词器内的文本/计时编辑只写入**当前记录的快照**，不回写其它记录；如需以新录音重建时间轴，重新识别即可产生新快照并自动成为 active。
- 媒体默认**引用原位路径**（不复制，HIRES/视频体积大），导入时计算 `sha256` 与文件大小；文件被移动/删除时记录页显示「断链」状态并提供重新定位；每条材料可选「复制入资料库」。存储设置覆盖模型/缓存/导出目录，不改变媒体策略。

### 5.6 模块系统（SDK）
- 渲染层：`src/renderer/modules/<id>/manifest.ts`（id、名称 i18n、图标、路由、Dashboard 卡片、排序位）；`import.meta.glob` 自动收集注册。新增模块 = 新建目录 + manifest；脚手架 `npm run gen:module <name>` 生成模板。
- 主进程：`registerModuleServices({ id, handlers })`，IPC 通道命名 `mod:<id>:<method>`，preload 白名单自动同步。
- 共享类型包 `packages/shared`（transcript 模型、IPC 契约、provider 接口）——未来 Android/复用核心逻辑的边界。
- 文档：`docs/modules-dev.md`（中文，含完整示例模块与调试指引）。

### 5.7 数据与存储
`userData/aurora/`：`settings.json`；`models/`；`records/index.json` + `records/transcripts/<id>.json`；`cache/peaks/`；`logs/`。原子写（tmp+rename）。仓储接口隔离存储实现（未来可换 SQLite）。

### 5.8 UI 设计系统
- 令牌：背景 `#0B0C12` 系分层表面；紫色主渐变（violet→indigo）；1px rgba 描边；backdrop-blur 磨砂；径向光晕与动态流光（背景 aurora 光带，低幅、低耗）；圆角 10/14/20；Inter + Plus Jakarta Sans（打包内置）；亮主题镜像映射。
- 动效原则：页面过渡 ≤240ms，弹簧用于卡片/星星，无意义动画一律砍；prefers-reduced-motion 尊重。
- 3D 星罐：玻璃（MeshPhysicalMaterial transmission）+ 折纸星（instanced Mesh，低多边形折角星）；积分发放 → 星星从罐口倾落入罐（简单刚体近似）+ 闲时漂浮；罐存量>200 封顶显示并记录真实数；非当前路由时暂停渲染。
- i18n：zh-CN 默认、en-US；模块命名空间；设置内切换即时生效。

### 5.9 安全
spawn 一律参数数组（禁 shell 字符串拼接）；IPC 入参路径白名单校验（限用户选择/授权目录）；CSP 严格；不渲染不可信 HTML（识别结果按纯文本处理）；下载模型校验 sha256；日志脱敏路径可选。

### 5.10 打包与分发
electron-builder → NSIS x64 安装包（预计 ~300MB：Electron + ffmpeg/ffprobe/whisper-cli + whisper base 模型内置，**装完即离线可用**）；extraResources：`bin/*.exe(+dll)` 与 `models/whisper-base.bin`；sherpa 质量层模型（SenseVoice/VAD/punc/TTS/说话人分离）首次使用时从 ModelScope / hf-mirror 下载（进度/断点/校验/手动导入兜底）；自动更新 v1 不做（预留 feed 配置）。

## 6. 数据模型（摘要）

- `Material { id(fingerprint), category: 'lesson-1..10' | 'pre-intro' | 'pre-childhood' | 'pre-traffic' | 'pre-house' | 'other', activeRecordId, title }`
- `RecognitionRecord { id, materialId, createdAt, sourcePath, sourceType, mediaHash, textFingerprint, engine, model, language, durationMs, wordCount, transcriptId, status, options }`
- `PracticeRecord { id, materialId, recordId, startedAt, completed(Boolean), listenedMs }`（提词器跟播 ≥80% 时长记为完成）
- `DailyActivity { date, recognitionCount, practiceCount, pointsEarned }`（由两类记录聚合，不双写）
- `WeekSet { isoWeek, drawnLessonIds[2], drawnPreId, createdAt }`（本周抽题结果）
- `StarEvent { id, date, recordId, style }`（星罐渲染序列，识别+练习均发放）
- `TranscriptDoc` 见 5.4。

## 7. 里程碑

- M0 脚手架：electron-vite 工程、令牌与主题、i18n、路由壳、IPC SDK、二进制自检、CI 级 lint/typecheck。
- M1 设计系统 + Dashboard 壳（侧栏/顶栏/卡片体系/日历组件/星罐占位）。
- M2 播放引擎（E1+E2）+ 音频分析波形。
- M3 提词器（三模式、校正、导入导出、专注模式、练习记录埋点）。
- M4 识别管线（whisper.cpp Provider、队列、输出、记录去重、材料/快照模型）。
- M5 识别工作台 UI + 结果编辑器 + 送入提词器闭环 + TTS 合成 Provider。
- M6 学习日历 + 双维度积分 + 3D 星罐动效。
- M7 sherpa 质量层 Provider（SenseVoice/VAD/标点/说话人分离/TTS 模型）+ 模型管理器 UI。
- M8 本周任务（抽题+练习集）+ 媒体工具箱 + 模块 SDK 文档 + 打磨（快捷操作、空态、错误态、双语润色、性能）。
- M9 打包验收：NSIS 安装、真实媒体回归、用户旅程走查（拖入→识别→提词→积分→日历→抽题）。

## 8. 我拍板的决定（builder 不必再问）

- 双播放引擎（E1 默认/E2 兜底），而非单一方案——质量与兼容兼得。
- whisper.cpp 默认 Provider + sherpa 质量 Provider，全部可插拔。
- OCR 用 tesseract.js（WASM，eng+chi_sim 内置），RapidOCR 列为未来 Provider。
- 存储 JSON + 仓储接口，不上 SQLite。
- 模块 = 仓库内代码 + SDK + 文档 + 脚手架，不做动态插件沙箱。
- 识别记录「去重材料、不去重活动」；材料主键 = 文本指纹；每记录独立时间轴快照；active 指向最新记录。
- 积分：识别 +1、练习完成 +1（双维度）；星罐两者均发放。
- 纯文字材料：本地 TTS（sherpa VITS）合成后进入同一提词链路（用户已确认）。
- 本周随机抽题（2 课文 + 1 pre）做进 v1（用户已确认）。
- 媒体默认引用原位 + 断链检测 + 可选复制入资料库；sha256 导入时计算。
- 纯 CPU 推理（Ryzen 5 5500U）：base 内置默认、small/medium 可选下载、SenseVoice 为质量推荐；模型走 ModelScope/hf-mirror + 断点 + 校验 + 手动导入。
- 安装包内置 ffmpeg 与 whisper base 模型（~300MB），装完即离线可用。
- Windows 桌面先行；共享包边界为未来 Android 复用。
- 图标体系 Phosphor；字体 Inter/Plus Jakarta Sans 内置打包。

## 9. 留给 builder 的空间

组件拆分与文件结构、动画细节参数、3D 星罐的具体几何与材质调参、worklet 缓冲策略、sherpa 模型具体选型与体积、Playwright 冒烟范围、工具箱 UI 的具体交互细节——均可自行决定，不改变本设计。
