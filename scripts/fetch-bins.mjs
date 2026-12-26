import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dest = join(root, 'resources', 'bin')

function curlTo(url, out, maxTimeSec) {
  console.log('downloading', url)
  execFileSync('curl', ['-fL', '--retry', '1', '--max-time', String(maxTimeSec), '-o', out, url], {
    stdio: 'inherit'
  })
}

/** 递归查找文件（大小写不敏感），返回首个绝对路径或 null */
function findFile(dir, name) {
  const wanted = name.toLowerCase()
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase() === wanted) {
      return join(entry.parentPath, entry.name)
    }
  }
  return null
}

/** 跨环境解压 zip：优先 unzip（git-bash 常见），缺失时回退 PowerShell Expand-Archive（GitHub runner / 原生 PowerShell 环境） */
function extractZip(zip, dest) {
  try {
    execFileSync('unzip', ['-o', '-q', zip, '-d', dest], { stdio: 'inherit' })
    return
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err
  }
  const esc = (v) => v.replace(/'/g, "''")
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -Force -LiteralPath '${esc(zip)}' -DestinationPath '${esc(dest)}'`
    ],
    { stdio: 'inherit' }
  )
}

// ---------------------------------------------------------------------------
// ffmpeg / ffprobe — Jellyfin ffmpeg 8.1.3（clang-gpl），国内镜像优先，上游兜底
// ---------------------------------------------------------------------------
// CI/海外环境：AURORA_BINS_PREFER_DIRECT=1 时上游直连优先、国内镜像兜底
const PREFER_DIRECT = process.env['AURORA_BINS_PREFER_DIRECT'] === '1'

const FFMPEG_SOURCES = [
  'https://mirror.lzu.edu.cn/jellyfin/ffmpeg/windows/8.x/8.1.3-2/win64/jellyfin-ffmpeg_8.1.3-2_portable_win64-clang-gpl.zip',
  'https://repo.jellyfin.org/files/ffmpeg/windows/8.x/8.1.3-2/win64/jellyfin-ffmpeg_8.1.3-2_portable_win64-clang-gpl.zip'
]

function ffmpegSources() {
  return PREFER_DIRECT ? [...FFMPEG_SOURCES].reverse() : FFMPEG_SOURCES
}

function fetchFfmpeg() {
  if (existsSync(join(dest, 'ffmpeg.exe')) && existsSync(join(dest, 'ffprobe.exe'))) {
    console.log('ffmpeg already present, skip')
    return
  }
  const zip = join(tmpdir(), 'jellyfin-ffmpeg-win64.zip')
  let downloaded = false
  for (const url of ffmpegSources()) {
    try {
      curlTo(url, zip, 600)
      downloaded = true
      break
    } catch {
      console.warn('ffmpeg source failed, trying next:', url)
    }
  }
  if (!downloaded) {
    console.error('ffmpeg: all sources failed')
    process.exitCode = 1
    return
  }
  const work = mkdtempSync(join(tmpdir(), 'ffmpeg-x-'))
  extractZip(zip, work)
  copyFileSync(join(work, 'ffmpeg.exe'), join(dest, 'ffmpeg.exe'))
  copyFileSync(join(work, 'ffprobe.exe'), join(dest, 'ffprobe.exe'))
  rmSync(work, { recursive: true, force: true })
  rmSync(zip, { force: true })
  console.log('ffmpeg installed to', dest)
}

// ---------------------------------------------------------------------------
// whisper-cli — whisper.cpp v1.9.1 whisper-blas-bin-x64.zip，整包解压到 bin/whisper/
// ---------------------------------------------------------------------------
const WHISPER_DIR = join(dest, 'whisper')
const WHISPER_SOURCES = [
  'https://ghproxy.net/https://github.com/ggerganov/whisper.cpp/releases/download/v1.9.1/whisper-blas-bin-x64.zip',
  'https://github.com/ggerganov/whisper.cpp/releases/download/v1.9.1/whisper-blas-bin-x64.zip',
  'https://ghproxy.net/https://github.com/ggerganov/whisper.cpp/releases/latest/download/whisper-blas-bin-x64.zip',
  'https://github.com/ggerganov/whisper.cpp/releases/latest/download/whisper-blas-bin-x64.zip'
]
function whisperSources() {
  if (!PREFER_DIRECT) return WHISPER_SOURCES
  const direct = WHISPER_SOURCES.filter((u) => !u.startsWith('https://ghproxy.net/'))
  const proxied = WHISPER_SOURCES.filter((u) => u.startsWith('https://ghproxy.net/'))
  return [...direct, ...proxied]
}
// 控制器预取路径（git bash /tmp 即系统 temp）；存在则优先解压、用毕删除
const PREFETCHED_ZIP = join(tmpdir(), 'whisper-bin.zip')

/** 解压并安装 whisper 整包（exe 所在目录的全部文件 → bin/whisper/）；成功返回 true */
function installWhisperFromZip(zip, label) {
  const work = mkdtempSync(join(tmpdir(), 'whisper-x-'))
  try {
    // 解压即校验：残缺 zip 在解压阶段失败，避免半包（unzip 缺失时回退 Expand-Archive）
    extractZip(zip, work)
    let cli = findFile(work, 'whisper-cli.exe')
    if (!cli) {
      const legacy = findFile(work, 'main.exe') // 老版本 release 用 main.exe
      if (!legacy) throw new Error('whisper-cli.exe / main.exe not found in zip')
      cli = legacy
    }
    const srcDir = dirname(cli)
    rmSync(WHISPER_DIR, { recursive: true, force: true })
    mkdirSync(WHISPER_DIR, { recursive: true })
    for (const name of readdirSync(srcDir)) {
      const src = join(srcDir, name)
      const target = name === basename(cli) && name !== 'whisper-cli.exe' ? 'whisper-cli.exe' : name
      cpSync(src, join(WHISPER_DIR, target), { recursive: statSync(src).isDirectory() })
    }
    console.log(`whisper installed from ${label} to`, WHISPER_DIR)
    return true
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

function fetchWhisper() {
  if (existsSync(join(WHISPER_DIR, 'whisper-cli.exe'))) {
    console.log('whisper already present, skip')
    return
  }
  let installed = false
  if (existsSync(PREFETCHED_ZIP)) {
    try {
      installWhisperFromZip(PREFETCHED_ZIP, `prefetched ${PREFETCHED_ZIP}`)
      installed = true
      rmSync(PREFETCHED_ZIP, { force: true })
      console.log('removed prefetched zip', PREFETCHED_ZIP)
    } catch (err) {
      console.warn('prefetched zip unusable, will download instead:', err.message)
    }
  }
  if (!installed) {
    const zip = join(tmpdir(), 'whisper-blas-bin-x64.zip')
    for (const url of whisperSources()) {
      try {
        curlTo(url, zip, 900)
        installed = installWhisperFromZip(zip, url)
        rmSync(zip, { force: true })
        break
      } catch (err) {
        console.warn('whisper source failed, trying next:', url, '-', err.message)
        rmSync(zip, { force: true })
      }
    }
  }
  if (!installed) {
    // Ruling Q2：双源均失败 → 报错退出，不臆造二进制
    console.error('whisper: all sources failed')
    process.exitCode = 1
  }
}

mkdirSync(dest, { recursive: true })
fetchFfmpeg()
fetchWhisper()
