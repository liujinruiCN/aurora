# Aurora 计划 3：识别工作台（whisper.cpp + 材料/记录 + TTS）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付本地识别工作台闭环：拖拽任意音频/视频/图片/文本 → 本地 whisper.cpp 识别（含词级时间戳与不确定标记）→ 结果编辑 → 一键送入提词器；识别记录按文本指纹去重（同文本不重复入库但每次识别都记一次活动）；纯文本可经 TTS 合成音频后进入提词链路。

**Architecture:** 识别 Provider 接口放 `src/shared`（Plan 4 接 sherpa 质量层不破契约）；主进程 `RecognitionService`（队列/预处理/后处理/落盘）+ `LibraryService`（材料/记录/指纹）+ `TtsService`（sherpa-onnx-node，不可用时回退 Windows SAPI 合成）；ffmpeg 抽 16k mono WAV，whisper-cli 输出全量 JSON token 时间戳；渲染层识别页沿用设计令牌与现有组件。

**Tech Stack:** 无新框架；新增 `sherpa-onnx-node`（N-API 预编译，可行性在 T1 验证，失败走 SAPI 回退不阻塞）、whisper-cli.exe（随 Plan 2 的 `scripts/fetch-bins.mjs` 扩展获取）、whisper base 模型（hf-mirror 下载）。

**Spec:** `docs/superpowers/specs/2026-12-17-aurora-design.md`（§5.5/5.9、§2 目标 3、M4+M5）

## Global Constraints

- 纯离线；模型/二进制经镜像下载（hf-mirror / ModelScope / ghproxy 备用），sha256 校验，可手动导入。
- spawn/execFile 仅参数数组；任务产物写 `userData/aurora/`（records/index.json、records/transcripts/<id>.json、records/practice.json 已存在、models/、cache/recognition/）。
- IPC 入参校验（path string + existsSync；参数白名单枚举）；识别任务单并发；取消要能终止子进程。
- 文本指纹 = sha256(规范化文本)（去空白、大小写、标点差异）；材料唯一，活动每次记录。
- 文案 i18n zh/en 对等；颜色仅令牌类；既有 102 单测 + 2 e2e 必须保持绿。
- 时间单位秒（float）/毫秒（存储整型）沿用 Plan 2 约定。

---

## 文件结构总览（新增/修改）

```
scripts/fetch-bins.mjs                # 扩展：whisper-cli.exe（ghproxy 备用源）
scripts/fetch-models.mjs              # 新增：whisper base 模型 + VITS TTS 模型（hf-mirror/ModelScope）
resources/bin/README.md               # 更新：whisper-cli 来源
src/shared/recognition.ts             # 识别选项/结果/引擎描述/语言枚举
src/shared/providers.ts               # RecognitionProvider / TtsProvider 接口
src/shared/normalize.ts               # 文本规范化 + 指纹 + 不确定标记规则（纯函数）
src/shared/fingerprint.ts             # sha256（WebCrypto 不可用于主进程 → node crypto，做成注入式）
src/main/services/models.ts           # 模型目录/校验/导入（ModelManager-lite）
src/main/services/recognition.ts      # 队列 + 预处理 + provider 调度 + 落盘
src/main/services/providers/whisper-cli.ts
src/main/services/providers/text.ts   # 后端"转写文本"（txt/md/json/srt/vtt 直读）
src/main/services/providers/ocr.ts    # tesseract.js WASM（eng+chi_sim 语言包经脚本下载）
src/main/services/library.ts          # Material/Record/fingerprint 去重
src/main/services/tts.ts              # TTS 调度（sherpa → SAPI 回退）
src/main/services/providers/tts-sherpa.ts, tts-sapi.ts
src/main/ipc.ts                       # bindRecognition/bindLibrary/bindTts(bindModels)
src/shared/ipc.ts                     # 通道 + AuroraApi 扩展
src/preload/index.ts                  # 暴露 recognition/library/models/tts
src/renderer/src/state/recognize.ts   # 识别页 store（参数/任务/结果）
src/renderer/src/modules/recognize/page.tsx           # 页面（替换占位）
src/renderer/src/modules/recognize/components/dropzone.tsx    # 动效箭头拖拽区
src/renderer/src/modules/recognize/components/params-panel.tsx
src/renderer/src/modules/recognize/components/result-panel.tsx
src/renderer/src/modules/records/page.tsx             # 记录页（替换占位）
src/renderer/src/modules/recognition-utils/*          # 输出格式组装（txt/md/csv 与 srt/vtt/json 复用）
src/main/services/writers.ts          # 输出文件写入（识别目录）
src/renderer/src/locales/*.ts         # recognize.* / records.* 命名空间
e2e/recognize.spec.ts                 # 文本后端全链路（无需模型）
test/*                                # 各 TDD 任务
```

---

### Task 1: 依赖与资产可行性（whisper-cli + 模型 + sherpa 探针）

**Files:**
- Modify: `scripts/fetch-bins.mjs`（追加 whisper-cli.exe）、`resources/bin/README.md`
- Create: `scripts/fetch-models.mjs`、`src/main/services/models.ts`、`test/models.test.ts`

**Interfaces:**
- Produces:
  - `MODEL_CATALOG: ModelEntry[]`，`ModelEntry = { id: 'whisper-base' | 'vits-zh' | 'vits-en'; kind: 'whisper' | 'tts'; fileName: string; urls: string[]; sha256: string; bytes: number }`
  - `createModelManager(modelsDir: string)`：`list(): Promise<ModelStatus[]>`（present/size/mtime）、`download(id, onProgress): Promise<void>`（断点、sha256 校验、原子 rename）、`importLocal(id, filePath): Promise<void>`、`remove(id)`。
  - whisper-cli 获取：`fetch-bins.mjs` 增加第二段（已存在则跳过）：优先 `https://ghproxy.net/https://github.com/ggerganov/whisper.cpp/releases/download/v1.9.1/whisper-blas-bin-x64.zip`，回退 `https://github.com/ggerganov/whisper.cpp/releases/download/v1.9.1/whisper-blas-bin-x64.zip`；解压后复制 `whisper-cli.exe`（Release 里 exe 名单视 zip 实际内容，允许 `main.exe→whisper-cli.exe` 重命名）与所需 dll 到 resources/bin。
  - 模型地址（hf-mirror hf 前缀 + ModelScope 回退）：
    - whisper-base：`https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin`（~148MB）
    - vits-zh：ModelScope `csukuangfj/vits-zh-hf-fanchen-C` 对应 sherpa 导出的 `vits-zh-hf-fanchen-C.onnx`（~70MB，T1 验证 URL 有效性，失效则从 sherpa-onnx 官方 release assets 取）
    - vits-en：`vits-piper-en_US-lessac-medium`（sherpa-onnx release assets，~60MB）
- 探针（T1 关键可行性验证，结果写报告与 ledger）：
  - `npm i sherpa-onnx-node` 后 `node -e "const s=require('sherpa-onnx-node'); console.log(Object.keys(s))"` 能加载 → TTS 走 sherpa；失败则 T2 起 TTS 仅实现 SAPI（Ruling Q1）。

- [ ] **Step 1: 写 models 测试（RED→GREEN）**

`test/models.test.ts`：catalog 每项字段齐全且 sha256 为 64 hex（sha256 允许 `'TBD-BOOTSTRAP'` 常量则在下载时按远端 `x-linked-etag` 学习一次并落盘 cache——测试只断言格式或该哨兵）；`list()` 对空目录返回 3 项 present:false；`remove()` 对不存在不抛错。

- [ ] **Step 2: 实现 models.ts（下载器）** — 用 Node 内置 `https`（跟随重定向手写 5 跳）+ Range 续传写 `.part`；`crypto.createHash('sha256')` 流式校验；成功后 `rename`。若 catalog sha 为哨兵则首次下载后把实际 hash 写入 `models/.hashes.json` 供后续校验（测试覆盖该分支）。

- [ ] **Step 3: 跑脚本**：`node scripts/fetch-bins.mjs`（whisper-cli，允许后台长跑，超时 30 分钟；失败按 Ruling Q2 处理）；`node scripts/fetch-models.mjs whisper-base`（148MB，hf-mirror；成功记 sha 到 .hashes.json）。
- [ ] **Step 4: sherpa 探针**（如上，结果入报告）。
- [ ] **Step 5: 验证 + Commit** — `feat: add whisper/tis assets fetch and model manager`

---

### Task 2: 共享识别契约 + 规范化/指纹/不确定标记（TDD）

**Files:**
- Create: `src/shared/recognition.ts`、`src/shared/providers.ts`、`src/shared/normalize.ts`、`test/normalize.test.ts`

**Interfaces:**
- Produces:
  - `type RecognitionBackend = 'auto' | 'text' | 'stt' | 'ocr'`
  - `interface RecognitionOptions { engine: EngineId; language: string; backend: RecognitionBackend; diarize: boolean; timestamps: boolean; markUncertain: boolean; punctuation: boolean; normalizeText: boolean; outputs: OutputFormat[] }`
  - `type OutputFormat = 'txt' | 'md' | 'srt' | 'vtt' | 'json' | 'csv'`；`'all'` 在 UI 层展开为全集
  - `type EngineId = 'whisper-base' | 'whisper-small' | 'text' | 'ocr'`（更多在 Plan 4 追加）
  - `interface RecognitionProvider { id: EngineId; label: string; supports(opts): { ok: true } | { ok: false; reason: string }; recognize(input: ProviderInput, ctx: { onProgress(p: number): void; signal: AbortSignal }): Promise<TranscriptDoc> }`
  - `ProviderInput = { kind: 'media' | 'text' | 'image'; path: string }`
  - `interface TtsProvider { id: 'sherpa' | 'sapi'; synthesize(text: string, opts: { language: string; voice?: string }): Promise<{ wavPath: string; durationMs: number; words: TranscriptWord[] }> }`
  - normalize.ts：`normalizeForFingerprint(text): string`（小写、去标点空白、全角半角归一）、`textFingerprint(text): string`（注入 hash 函数：`(s)=>string` 便于浏览器/Node 通用——接口 `textFingerprint(text, sha256: (s: string) => Promise<string>)`）、`markUncertain(doc, threshold=0.45): TranscriptDoc`（word.conf < threshold 时在 UI 显示用 flag：给 word 加 `uncertain?: true` 扩展——扩展 TranscriptWord：`conf?` 已存在，规则=conf!==undefined && conf<threshold）、`applyBasicPunctuation(doc)`（句子首字母大写 + 段尾补句号，已有标点不动；CJK 不补空格）。

- [ ] **Step 1: `test/normalize.test.ts`**：fingerprint 对 "Hello,  World!" 与 "hello world" 相等；全角变体相等；markUncertain 标出低置信词；punctuation 对无句末标点段补 `.`、已有 `?` 不动、中文补 `。`。
- [ ] **Step 2: RED → Step 3: 实现 → Step 4: GREEN + typecheck**。
- [ ] **Step 5: Commit** — `feat: add recognition contracts and text normalization`

---

### Task 3: whisper-cli Provider（JSON 解析 TDD + 可选真跑集成测试）

**Files:**
- Create: `src/main/services/providers/whisper-cli.ts`、`test/whisper-provider.test.ts`

**Interfaces:**
- Produces: `createWhisperProvider(deps: { binPath: string; modelPath: string; run?: typeof runWhisper }): RecognitionProvider`
  - `supports`: 引擎 whisper-* 且输入 kind media。
  - `recognize`: spawn `whisper-cli -m model -f 16k.wav -oj -of <tmp/out> -l <lang> -ml 1 -sow`（`-ml 1 -sow` 强制按词切分产生词级 token 时间；若该版本参数不同，按 `whisper-cli --help` 实际调整并在报告注明）；读取 `<out>.json` → `parseWhisperJson(json, opts)` 纯函数（导出）→ TranscriptDoc；进度按 stderr 中 `[Progress]` 行模拟或按文件时长估算（ctx.onProgress 每 2s 一次推算值）。
  - `parseWhisperJson`：兼容两种形状——(a) `transcription[]` 数组含 `timestamps{t0,t1}` 与 `tokens[{text,t0,t1,p}]`；(b) `segments[]`。Token 合并成词：以文本前导空格为词边界；词 conf = 其 tokens p 的最小值；t0/t1 秒化。无 token 形状时回退整段（words 空，交由 interpolate 兜底）。
- 真跑集成测试：`describe.skipIf(!existsSync(bin) || !existsSync(model))`，用 Plan 2 的 sine.wav（静音/正弦会有空文本或幻觉——断言 `transcript.version === 1` 即可）。（模型已在 T1 下载，因此会执行。）

- [ ] Steps：fixture JSON（含 tokens 的样本字符串，覆盖 merge、conf、空格边界、CJK）→ 测试 RED → 实现 parseWhisperJson + provider → GREEN → 集成测试通过 → Commit `feat: add whisper-cli recognition provider`

---

### Task 4: LibraryService（材料/记录/指纹去重）+ 输出写入器（TDD）

**Files:**
- Create: `src/main/services/library.ts`、`src/main/services/writers.ts`、`test/library.test.ts`、`test/writers.test.ts`

**Interfaces:**
- Produces:
  - `createLibraryService(baseDir)`：
    - `index`：`records/index.json`（原子写），`RecordEntry = { id, materialId, createdAt, sourcePath, sourceType, mediaHash, fingerprint, engine, language, durationMs, wordCount, transcriptId, status, title }`
    - `MaterialEntry = { id (= fingerprint), category: 'lesson'|'pre'|'other', title, activeRecordId }`
    - `registerResult(input: { sourcePath, sourceType, mediaHash, doc, engine, language, durationMs, titleHint }): Promise<{ record: RecordEntry; material: MaterialEntry; isNewMaterial: boolean }>` — 写 `records/transcripts/<recordId>.json`；指纹用注入 sha256（node:crypto）；同指纹：材料沿用并更新 activeRecordId、`isNewMaterial=false`；记录每次新增。
    - `listMaterials()`、`listRecords()`、`getTranscript(recordId)`、`setCategory(materialId, category)`、`relinkActive(materialId, recordId)`、`removeRecord(id)`（不动 transcripts 文件，Plan 4 清理策略）。
  - `writers.ts`：`writeOutputs(dir, baseName, doc, formats): Promise<string[]>`；txt（纯文本段行）、md（`## 段号` + 行）、csv（`segment_start,segment_end,text`）、srt/vtt/json 复用 `src/shared/transcript/writer.ts`（json 用 toJson）。

- [ ] Steps：库测试（首录 isNewMaterial=true；同文本二次注册 isNewMaterial=false 且记录+1、active 指向新记录；transcript 文件落盘；损坏 index 回退空）→ writers 测试（五格式文件存在且 srt 可被 parseSrt 回读）→ RED→实现→GREEN → Commit `feat: add library service with fingerprint dedupe and writers`

---

### Task 5: RecognitionService（队列/预处理/后处理/多后端）+ IPC

**Files:**
- Create: `src/main/services/recognition.ts`、`src/main/services/providers/text.ts`、`src/main/services/providers/ocr.ts`、`test/recognition-service.test.ts`
- Modify: `src/shared/ipc.ts`、`src/main/ipc.ts`、`src/main/index.ts`、`src/preload/index.ts`、`src/preload/index.d.ts`

**Interfaces:**
- Produces:
  - `createRecognitionService(deps: { media: MediaService; providers: Record<EngineId, RecognitionProvider>; library; writersDir; tmpDir; hash }):`
    - `enqueue(input: { path: string; options: RecognitionOptions }): Promise<{ jobId: string }>`
    - `subscribe(cb: (e: JobEvent) => void): () => void`；`JobEvent = { jobId, phase: 'preprocess'|'recognize'|'post'|'write'|'done'|'error', progress: 0..1, record?, isNewMaterial?, outputs?, error? }`
    - `cancel(jobId)`；单并发排队（FIFO），取消终止子进程与临时文件。
    - 后端解析：`auto` → text 后缀走 text、图片后缀走 ocr、其余 stt；显式 backend 覆盖。
    - 预处理：stt 用 ffmpeg `-ac 1 -ar 16000 -f wav` 到 `cache/recognition/<jobId>.wav`；完成后删除。
    - 后处理按 options：punctuation → normalizeText → markUncertain（threshold 0.45）→ 指纹/入库 → writers（exportedDir 同级 `<mediaDir>/aurora-exports/<baseName>.<fmt>`？——选 userData `exports/`，并在结果 UI 提供「打开所在文件夹」，Ruling Q3）。
  - OCR provider：tesseract.js（`createWorker('eng+chi_sim')`），语言包经 `scripts/fetch-models.mjs ocr-lang` 下载到 `models/tessdata/`，worker 参数 `langPath` 指向本地（完全离线）。图片文本 → 单段 doc（words 空，段按行）。
  - text provider：读文件 utf8；`.json` → parseJson；`.srt/.vtt` → 对应 parser + interpolateWords；`.txt/.md` → 按行成段（start=end=0，words 空；TTS/提词时由 interpolate 以 0 时长处理——Ruling Q4：text 直入提词时若时长为 0，提示先 TTS 合成）。
  - IPC：`recognition:start { path, options }` → jobId；`recognition:cancel`；事件经 `webContents.send('recognition:event', e)` + preload `onRecognitionEvent(cb)`；`recognition:pickOutputDir` 复用 dialog。
  - `windows.aurora.recognition = { start, cancel, onEvent }`。

- [ ] **Step 1: 失败测试**（用 fake provider+真 ffmpeg sine.wav）：enqueue→事件序列 done→record 入库→outputs 写出；取消 midway（fake provider 延迟）→ error(canceled) 且临时文件清理；auto 后端映射（txt→text、png→ocr（fake ocr）、wav→stt）。
- [ ] **Step 2: RED → 实现 → GREEN + typecheck + build**。
- [ ] **Step 3: Commit** — `feat: add recognition queue service with providers and ipc`

---

### Task 6: TTS（sherpa 或 SAPI 回退）+ 文本材料合成闭环

**Files:**
- Create: `src/main/services/tts.ts`、`src/main/services/providers/tts-sherpa.ts`、`src/main/services/providers/tts-sapi.ts`、`test/tts.test.ts`
- Modify: `scripts/fetch-models.mjs`（TTS 模型两项）

**Interfaces:**
- Produces: `createTtsService(deps: { available: 'sherpa' | 'sapi'; modelsDir; tmpDir }): { synthesize(text, opts): Promise<{ wavPath, durationMs, doc: TranscriptDoc }> }`
  - sherpa：`sherpa-onnx-node` OfflineTts（vits model .onnx + tokens/lexicon 文件按模型目录）。合成后 `durationMs = samples.length / sampleRate * 1000`；词时间：按字符（CJK）或词（拉丁）占比切分（Ruling Q5 文档化）。
  - sapi：PowerShell `Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).SetOutputToWaveFile(...)` 合成，词时间同样按占比。
  - wav 落在 `cache/tts/<hash>.wav`（16k+ 设备无关即可）。
  - IPC `tts:synthesize { text, language, titleHint }` → 合成 + library 注册（sourceType 'tts'，fingerprint 同文本规则）+ 返回 `{ record, material, isNewMaterial }`。
- 测试：占位 provider（fake）测 service 编排与占比切分函数 `distributeWordTimings(text, durationMs)`（纯函数 TDD：CJK 逐字、拉丁按词、总时长对齐）。
- 执行：若 T1 探针判定 sherpa 可用，则实现 sherpa 并提供 1 条真合成集成测试（skipIf 模型缺失）；否则实现 SAPI 并留 sherpa 插槽（接口已定），报告注明 Ruling Q1 分支。
- Commit `feat: add local tts synthesis pipeline`

---

### Task 7: 识别页 UI（拖拽区 + 参数面板 + store）

**Files:**
- Create: `src/renderer/src/state/recognize.ts`、`src/renderer/src/modules/recognize/page.tsx`（替换占位）、`components/dropzone.tsx`、`components/params-panel.tsx`
- Modify: `src/renderer/src/modules/registry.tsx`（recognize 换真实页面）、locales

**Interfaces:**
- store `useRecognizeStore`：`{ file: { path, name, size, kind } | null; options: RecognitionOptions; engines: EngineMeta[]（IPC models:list+providers 元数据）; job: { id, phase, progress } | null; result: { record, material, isNewMaterial, outputs } | null; error: string | null; setFile/patchOptions/start/cancel/reset }`
- Dropzone：整卡片可拖放（`dropzone.tsx`，动效向下箭头：Framer Motion 循环 2.2s 上下浮动 + 进入 dragOver 放大 1.02/描边发光），file 通过 `window.aurora.file.getPathForFile`；点击打开媒体对话框（media/transcript/image/any —— dialog.open('any') 新枚举）；格式说明行：音频（mp3 wav flac ape m4a…）· 视频（mp4 mkv mov webm…）· 图片（png jpg webp…）· 文本（txt md json srt vtt）。
- ParamsPanel：引擎下拉（来自 IPC `recognition:engines`，含 available 标志与「模型管理」跳转设置占位提示）、语言下拉（auto=en? 语言 enum: auto/zh/en/ja/ko/fr/de/es/ru）、输出多选（6 格式 + 全部复选框）、后端单选（自动/转写文本/STT/OCR）、开关 4 个（diarize 带「需质量引擎（后续）」禁用提示；timestamps 默认开；markUncertain 默认开；punctuation 默认开；normalizeText 默认开）。
- Start 按钮 → `window.aurora.recognition.start`；事件订阅更新 job/result；成功 Toast「已收录入识别记录」+ `isNewMaterial===false` 时附加「同文材料已存在，本次仅记录活动」。
- Commit `feat: add recognition page with animated dropzone and params`

---

### Task 8: 结果面板 + 送入提词器 + 输出下载

**Files:**
- Create: `src/renderer/src/modules/recognize/components/result-panel.tsx`
- Modify: `recognize/page.tsx`、locales

**Interfaces:**
- ResultPanel：左列段落列表（每段：时间、文本；uncertain 词高亮 `text-warning`；编辑按钮复用 WordEditor 思路的段落级编辑：改文本/重打段起止——词级编辑进提词器做，此处控复杂度——Ruling Q6）；右列元信息（引擎/语言/时长/词数/指纹短码/材料状态徽标 新材料|已存在材料）+ 输出文件列表（点击打开所在文件夹：`recognition:revealOutputs` IPC → shell.showItemInFolder）+ 底部「送入提词器播放」（`usePlayerStore` 的 `openTranscript(doc)`（P14 内插）+ navigate('/teleprompter')；媒体源用记录的 sourcePath 调 openFile）与「存为材料到提词器但不播放」（同样 open 但停留识别页——简化为只保留前者 + 一个「仅打开提词器」按钮，Ruling Q7）。
- 段落文本编辑走 IPC `library:updateTranscript { recordId, doc }`（main 覆盖写 transcripts 文件并更新 wordCount）。
- Commit `feat: add recognition result panel and teleprompter handoff`

---

### Task 9: 记录页（一键重进 / 去重徽标 / 分类 / 断链）

**Files:**
- Create: `src/renderer/src/modules/records/page.tsx`（替换占位）、`state/records.ts`
- Modify: `registry.tsx`（records 换真实页）、`src/main/ipc.ts`（`library:list` / `library:setCategory` / `library:removeRecord` / `library:revealSource`）、locales

**Interfaces:**
- 列表按 createdAt 倒序；分组徽标：同 fingerprint 的第 2..n 条显示「同文重录」；每行一键「进入」→ 加载 transcript + 媒体（存在则带媒体，断链则仅文稿并显示警告徽标）→ 跳提词器；分类下拉（lesson/pre/other）写材料；删除记录（confirm）刷新列表；顶部搜索框（按 title/文本包含，客户端过滤）。
- Commit `feat: add records page with re-enter and dedupe badges`

---

### Task 10: e2e（文本后端全链路）+ 全量回归

**Files:**
- Create: `e2e/recognize.spec.ts`；可能调整 `electron.vite.config`（无需）
**Interfaces:** 复用 `AURORA_USER_DATA`；`AURORA_OPEN_FILE` 不用于此 spec。

- [ ] 流程：临时 userData；写入两个 fixture：`lesson.txt`（多行英文）与同文本 `lesson2.txt`；启动 app → 识别页 → 因无法 OS 拖拽，走「点击选择」按钮但 dialog 被桩（e2e 用 ipcMain eval 覆盖 `dialog:open` 返回 fixture 路径——沿用 Plan 2 技术）；断言：任务完成 toast「已收录」；结果面板词数>0（text 后端 words 由 interpolate 生成？Ruling Q4：text 后端不内插，words=空——那断言改为段落数>0 且「送入提词器」按钮可用）；点击送入提词器 → 路由切换 + 文件名显示；回记录页 → 1 条记录；再次识别 lesson2.txt → 记录 2 条且列表出现「同文重录」徽标；导出 srt 检查（识别 outputs 已在 exports 目录，e2e 直接读 userData exports 目录断言文件存在）。
- 最终回归：typecheck、full vitest、build、`npm run test:e2e`（3 specs）连跑两遍；真实 whisper 路径以 T3 集成测试 + 手动冒烟（dev 内跑一次 base 模型识别 sine.wav）作为证据写入报告。
- Commit `test: add recognition e2e and finalize plan 3`

---

## 自检（写计划时已完成）

- Spec 覆盖：§2-3 全部识别工作台要素（引擎下拉/语言/格式/后端/四开关/标点规范化/不确定标记/记录去重/一键重进/TTS 开路）；§5.5 管线一致；M4+M5 完整。
- 类型一致性：`EngineId`/`RecognitionOptions`/`TranscriptDoc`/`ProviderInput` 在 T2 定义、T3/T5/T6 消费；`library.registerResult` 形状在 T4 定义、T5/T8/T9 消费；`textFingerprint` 注入 hash 保持 shared 无 Node 依赖（node:crypto 在主进程注入）。
- Ruling 预案：Q1 sherpa 可行性失败→SAPI；Q2 whisper-cli 源均失败→BLOCKED 上报（不臆造）；Q3 导出位置 userData/exports；Q4 纯文本入提词需先 TTS（提示）；Q5 TTS 伪时间按占比；Q6 段落级编辑（词级留给提词器）；Q7 送入提词器双按钮简化。
- 后续衔接：Plan 4 在 `EngineId` 追加 sensevoice/paraformer，`RecognitionProvider` 契约不变；`records/index.json` 供日历聚合；TTS 真模型接入 ModelManager。

## 后续计划（边界处再落笔）
- Plan 4：学习日历/双维度积分/3D 星罐、本周抽题、sherpa 质量层（SenseVoice/VAD/标点/说话人分离）+ 模型管理器 UI。
- Plan 5：媒体工具箱、模块 SDK 文档与脚手架、打包（NSIS/extraResources/sandbox 决策/second-instance）、全量用户旅程。
