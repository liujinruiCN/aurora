# resources/bin

本目录存放随应用分发的原生二进制（已 gitignore，打包时经 extraResources 分发）：

- `ffmpeg.exe` / `ffprobe.exe` — 媒体探测与转码（Plan 2 引入）
- `whisper-cli.exe` — 后续任务引入

## 来源与许可

- 下载自 [Jellyfin FFmpeg Windows builds](https://repo.jellyfin.org/files/ffmpeg/windows/8.x/8.1.3-2/win64/)
  的 `jellyfin-ffmpeg_8.1.3-2_portable_win64-clang-gpl.zip`（ffmpeg 8.1.3，GPL 构建，
  分发时须遵守 GPL v3 条款）；国内优先走兰大镜像
  `https://mirror.lzu.edu.cn/jellyfin/ffmpeg/windows/...`。
- 二进制本身不受版本控制，仅本 README 入库。

## 重新获取

```bash
node scripts/fetch-bins.mjs
```

脚本检测到 `ffmpeg.exe` 与 `ffprobe.exe` 均已存在时跳过下载；否则从镜像源
下载压缩包（约 68 MB，镜像失败回退上游）并用 `unzip` 解压到本目录。
