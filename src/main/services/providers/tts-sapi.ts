import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { TtsProvider, TtsResult, TtsSynthesizeOptions } from '@shared/providers'
import { probeDurationMs } from './ffprobe'

/**
 * SAPI（Windows System.Speech）TTS provider —— 保底路径（Ruling Q17）。
 *
 * 实现方式：把待合成文本写入临时 UTF-8 文件（**带 BOM**，Windows PowerShell 5.1
 * 的 Get-Content 依赖 BOM 识别 UTF-8，否则中文按 ANSI 读入会乱码），再用一次
 * PowerShell 无沙盒启动读取文本、合成到 wav。参数经 arg 数组传递给 spawn（禁
 * shell 字符串拼接）；脚本内的路径以单引号字面量嵌入，内部单引号按 PowerShell
 * 规则双写转义。
 *
 * 输出格式为 SpeechSynthesizer.SetOutputToWaveFile 的默认格式（22.05kHz/16-bit
 * 单声道），时长交给 ffprobe 探测（deps.ffprobeBin），避免解析 wav 头。
 * 《zh》/《en》语言前缀会在已安装语音里挑选匹配 Culture 的音色（找不到则用默认）。
 */

export interface SapiProviderDeps {
  /** ffprobe.exe 绝对路径（resources/bin/ffprobe.exe） */
  ffprobeBin: string
  /** 测试注入：执行 PowerShell 脚本（默认 spawn powershell.exe） */
  run?: (script: string) => Promise<void>
  /** 测试注入：wav 时长探测（默认 ffprobe） */
  probe?: (wavPath: string) => Promise<number>
}

const POWERSHELL_TIMEOUT_MS = 120_000

/** 单引号路径字面量：内部单引号双写（PowerShell 转义规则） */
function quotePath(path: string): string {
  return `'${path.replace(/'/g, "''")}'`
}

/**
 * 组装 one-shot PowerShell 脚本：
 * 读文本 → 载入 System.Speech → （可选）按语言前缀选音色 → 输出 wav → Speak。
 * 导出以便单测直接断言脚本转义。
 */
export function buildSapiScript(textPath: string, wavPath: string, language: string): string {
  const parts = [
    `$ErrorActionPreference='Stop'`,
    `$t=Get-Content -Raw -LiteralPath ${quotePath(textPath)}`,
    `Add-Type -AssemblyName System.Speech`,
    `$s=New-Object System.Speech.Synthesis.SpeechSynthesizer`
  ]
  const prefix = language.startsWith('zh') ? 'zh' : language.startsWith('en') ? 'en' : null
  if (prefix !== null) {
    parts.push(
      `$v=$s.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo } | Where-Object { $_.Culture.Name -like '${prefix}*' } | Select-Object -First 1`,
      `if ($v) { $s.SelectVoice($v.Name) }`
    )
  }
  parts.push(
    `$s.SetOutputToWaveFile(${quotePath(wavPath)})`,
    `$s.Speak($t)`,
    `$s.Dispose()`
  )
  return parts.join('; ')
}

/** 默认 runner：spawn powershell.exe（arg 数组，windowsHide），聚合 stderr 尾部 */
function runPowerShell(script: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
    )
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      child.kill()
    }, POWERSHELL_TIMEOUT_MS)
    const settle = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000)
    })
    child.on('error', (err) => {
      settle(() => reject(new Error(`powershell failed to start: ${err.message}`)))
    })
    child.on('close', (code) => {
      if (code === 0) {
        settle(() => resolve())
      } else {
        settle(() => reject(new Error(`sapi synthesis failed (${String(code)}): ${stderr.trim()}`)))
      }
    })
  })
}

export function createSapiProvider(deps: SapiProviderDeps): TtsProvider {
  const run = deps.run ?? runPowerShell
  const probe = deps.probe ?? ((wavPath: string) => probeDurationMs(deps.ffprobeBin, wavPath))

  return {
    id: 'sapi',
    async synthesize(text: string, opts: TtsSynthesizeOptions): Promise<TtsResult> {
      await mkdir(dirname(opts.wavPath), { recursive: true })
      // 临时文本与被合成 wav 同目录（目录已确保存在，finally 清理）
      const textPath = `${opts.wavPath}.src.txt`
      await writeFile(textPath, `\ufeff${text}`, 'utf8')
      try {
        await run(buildSapiScript(textPath, opts.wavPath, opts.language))
      } finally {
        await rm(textPath, { force: true }).catch(() => undefined)
      }
      if (!existsSync(opts.wavPath)) throw new Error('sapi produced no wav')
      const durationMs = await probe(opts.wavPath)
      if (!Number.isFinite(durationMs) || durationMs <= 0) {
        throw new Error('sapi produced an empty wav')
      }
      return { wavPath: opts.wavPath, durationMs }
    }
  }
}
