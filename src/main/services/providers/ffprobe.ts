import { execFile } from 'node:child_process'

/**
 * TTS provider 共用的 ffprobe 时长探测（毫秒）。
 * 独立小函数（不依赖 MediaService）：wav 落盘后只需 format.duration，
 * 避免服务层为一次探测耦合整个媒体服务。
 */
export function probeDurationMs(ffprobeBin: string, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    execFile(
      ffprobeBin,
      ['-v', 'error', '-print_format', 'json', '-show_format', path],
      { timeout: 15000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) {
          reject(new Error(`ffprobe failed: ${err.message}`))
          return
        }
        let durationSec = Number.NaN
        try {
          const parsed = JSON.parse(stdout) as { format?: { duration?: string } }
          durationSec = Number.parseFloat(parsed.format?.duration ?? '')
        } catch {
          // fallthrough → 下方统一报错
        }
        if (!Number.isFinite(durationSec)) {
          reject(new Error('cannot read duration'))
          return
        }
        resolve(Math.round(durationSec * 1000))
      }
    )
  })
}
