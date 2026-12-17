# resources/bin

本目录存放随应用分发的原生二进制（已 gitignore，打包时经 extraResources 分发）：

- `ffmpeg.exe` / `ffprobe.exe` — 媒体探测与转码（Plan 2 引入）
- `whisper/whisper-cli.exe`（含同级 dll，整包解压）— 语音识别（Plan 3 引入）

## 来源与许可

- 下载自 [Jellyfin FFmpeg Windows builds](https://repo.jellyfin.org/files/ffmpeg/windows/8.x/8.1.3-2/win64/)
  的 `jellyfin-ffmpeg_8.1.3-2_portable_win64-clang-gpl.zip`（ffmpeg 8.1.3，GPL 构建，
  分发时须遵守 GPL v3 条款）；国内优先走兰大镜像
  `https://mirror.lzu.edu.cn/jellyfin/ffmpeg/windows/...`。
- whisper 取自 [whisper.cpp releases](https://github.com/ggerganov/whisper.cpp/releases)
  的 `whisper-blas-bin-x64.zip`（v1.9.1，MIT 许可），国内优先走 `ghproxy.net` 代理；
  整包解压到 `whisper/` 子目录（whisper-cli.exe 与 dll 必须同级）。
- 二进制本身不受版本控制，仅本 README 入库。

## 模型（resources/models，gitignore）

- `ggml-base.bin`（whisper base，~148MB）：`node scripts/fetch-models.mjs whisper-base`
- 首次下载后实际 sha256 学习并记录在 `resources/models/.hashes.json`，
  `src/main/services/models.ts` 的 ModelManager 以该值为校验依据。
- TTS 语音包（MeloTTS 中英，`tts-melo` 归档约 159MB）：`node scripts/fetch-models.mjs tts-melo`
  或设置页下载，解包到 `tts-zh/`（首选；归档内为 `vits-melo-tts-zh_en` 内容）；
  `tts-sherpa/` 为手动备用目录。目录内需包含 `model.onnx`（或任意 `*.onnx`）与
  `tokens.txt`（可选 `lexicon.txt`、`dict/` 等）。模型目录就绪时 TTS 运行时
  自动选 sherpa（同时服务 zh / en），否则回退 Windows SAPI（System.Speech，无需模型）；
  详见 `src/main/services/tts.ts` 与 `src/main/services/providers/tts-sherpa.ts` 的注释。
- ASR 质量引擎（sherpa-onnx，Plan 4 T8）：
  - SenseVoice：`node scripts/fetch-models.mjs sensevoice`（ghproxy 优先，归档 ~1GB，
    含 fp32 + int8；GNU tar 解包剥离顶层目录到 `sensevoice/`）。
  - Paraformer-zh（R4 可选，归档 ~950MB）：`node scripts/fetch-models.mjs paraformer-zh`
    （默认不下载）。
  - 目录内需包含 `*.onnx`（优先 `model.int8.onnx`）与 `tokens.txt` 才激活；详见
    `src/main/services/providers/sherpa-asr.ts`。

## 重新获取

```bash
node scripts/fetch-bins.mjs
node scripts/fetch-models.mjs whisper-base
```

`fetch-bins.mjs` 按段检测：`ffmpeg.exe`/`ffprobe.exe` 均已存在则跳过 ffmpeg；
`whisper/whisper-cli.exe` 存在则跳过 whisper。下载压缩包（ffmpeg 约 68MB，
whisper 约 20MB，镜像失败回退上游）后用 `unzip` 解压安装。
