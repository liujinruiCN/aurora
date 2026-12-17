import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface BinCheck {
  present: boolean
  version: string | null
  path: string
}

export function resolveBinsDir(isPackaged: boolean, appPath: string, resourcesPath: string): string {
  return isPackaged ? join(resourcesPath, 'bin') : join(appPath, 'resources', 'bin')
}

/** whisper 二进制整包解压在 binsDir/whisper/（whisper-cli.exe + 同级 dll） */
export function whisperBinPath(binsDir: string): string {
  return join(binsDir, 'whisper', 'whisper-cli.exe')
}

function probe(exe: string): Promise<BinCheck> {
  return new Promise((resolve) => {
    if (!existsSync(exe)) return resolve({ present: false, version: null, path: exe })
    execFile(exe, ['-version'], { timeout: 5000 }, (err, stdout) => {
      const version = err ? null : (stdout.split(/\r?\n/)[0] ?? null)
      resolve({ present: !err, version, path: exe })
    })
  })
}

export async function checkBins(dir: string): Promise<{ ffmpeg: BinCheck; ffprobe: BinCheck }> {
  const [ffmpeg, ffprobe] = await Promise.all([
    probe(join(dir, 'ffmpeg.exe')),
    probe(join(dir, 'ffprobe.exe'))
  ])
  return { ffmpeg, ffprobe }
}
