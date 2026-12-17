import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// Jellyfin ffmpeg 8.1.3（clang-gpl），国内镜像优先；上游 repo.jellyfin.org 兜底
const SOURCES = [
  'https://mirror.lzu.edu.cn/jellyfin/ffmpeg/windows/8.x/8.1.3-2/win64/jellyfin-ffmpeg_8.1.3-2_portable_win64-clang-gpl.zip',
  'https://repo.jellyfin.org/files/ffmpeg/windows/8.x/8.1.3-2/win64/jellyfin-ffmpeg_8.1.3-2_portable_win64-clang-gpl.zip'
]

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dest = join(root, 'resources', 'bin')
const zip = join(tmpdir(), 'jellyfin-ffmpeg-win64.zip')

if (existsSync(join(dest, 'ffmpeg.exe')) && existsSync(join(dest, 'ffprobe.exe'))) {
  console.log('bins already present, skip')
  process.exit(0)
}
mkdirSync(dest, { recursive: true })

let downloaded = false
for (const url of SOURCES) {
  try {
    console.log('downloading', url)
    execFileSync('curl', ['-fL', '--retry', '1', '--max-time', '600', '-o', zip, url], {
      stdio: 'inherit'
    })
    downloaded = true
    break
  } catch {
    console.warn('source failed, trying next:', url)
  }
}
if (!downloaded) {
  console.error('all sources failed')
  process.exit(1)
}

const work = mkdtempSync(join(tmpdir(), 'ffmpeg-x-'))
execFileSync('unzip', ['-o', '-q', zip, '-d', work], { stdio: 'inherit' })
copyFileSync(join(work, 'ffmpeg.exe'), join(dest, 'ffmpeg.exe'))
copyFileSync(join(work, 'ffprobe.exe'), join(dest, 'ffprobe.exe'))
rmSync(work, { recursive: true, force: true })
rmSync(zip, { force: true })
console.log('bins installed to', dest)
