import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { checkBins, resolveBinsDir, whisperBinPath } from '../src/main/services/bins'

describe('resolveBinsDir', () => {
  it('dev 取 appPath/resources/bin，packaged 取 resourcesPath/bin', () => {
    expect(resolveBinsDir(false, 'C:/app', 'C:/res')).toBe(join('C:/app', 'resources', 'bin'))
    expect(resolveBinsDir(true, 'C:/app', 'C:/res')).toBe(join('C:/res', 'bin'))
  })
})

describe('whisperBinPath', () => {
  it('whisper 整包目录下的 whisper-cli.exe', () => {
    expect(whisperBinPath(join('C:/app', 'resources', 'bin'))).toBe(
      join('C:/app', 'resources', 'bin', 'whisper', 'whisper-cli.exe')
    )
  })
})

describe('checkBins', () => {
  it('目录为空时返回 present:false 且不抛错', async () => {
    const r = await checkBins(join(process.cwd(), 'resources', 'bin', '__nonexistent__'))
    expect(r.ffmpeg.present).toBe(false)
    expect(r.ffprobe.present).toBe(false)
  })
  it('真实二进制存在时探测到版本（若已运行 fetch-bins）', async () => {
    const dir = join(process.cwd(), 'resources', 'bin')
    if (!existsSync(join(dir, 'ffmpeg.exe'))) return // 脚本未运行时跳过
    const r = await checkBins(dir)
    expect(r.ffmpeg.present).toBe(true)
    expect(r.ffmpeg.version).toMatch(/ffmpeg version/i)
  })
})
