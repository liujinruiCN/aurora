import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { TtsProvider, TtsResult, TtsSynthesizeOptions } from '@shared/providers'
import { probeDurationMs } from './ffprobe'

/**
 * sherpa-onnx VITS TTS provider —— 首选路径（Ruling Q17：仅当模型目录存在时
 * 运行时激活；sherpa-onnx-node 缺失/加载失败不崩应用，由服务层回退 SAPI）。
 *
 * 模型目录约定（任一存在即激活，优先级按数组顺序）：
 *   `<modelsDir>/tts-zh/`     ← 首选（如 vits-melo-tts-zh_en 解压内容）
 *   `<modelsDir>/tts-sherpa/` ← 备用
 * 激活判定 = 目录内存在 `*.onnx`（优先 model.onnx）且存在 `tokens.txt`；
 * 若同目录有 `lexicon.txt` 则一并传入（部分中文 VITS 模型需要）。
 *
 * API 形状（依据 sherpa-onnx-node@2.0.4 的 JSDoc typings：该包**没有 .d.ts**，
 * 类型在 node_modules/sherpa-onnx-node/types.js 中以 @typedef 声明）：
 *   new OfflineTts({ model: { vits: { model, tokens, lexicon? } }, numThreads })
 *   tts.generate({ text, sid, speed }) → { samples: Float32Array, sampleRate }
 *   tts.sampleRate / tts.numSpeakers
 *
 * durationMs 优先 ffprobe（校验落盘 wav），ffprobe 不可用时回退
 * `samples.length / sampleRate * 1000`（brief 公式）。
 */

/** 候选模型目录名（顺序即优先级；同时记录在 resources/bin/README.md） */
export const SHERPA_MODEL_DIR_NAMES = ['tts-zh', 'tts-sherpa'] as const

/** vits 配置中的路径集合（与 OfflineTtsVitsModelConfig 对齐） */
export interface SherpaVitsConfig {
  model: string
  tokens: string
  lexicon?: string
}

interface SherpaTtsConfig {
  model: { vits: SherpaVitsConfig }
  numThreads?: number
}

export interface SherpaGeneratedAudio {
  samples: Float32Array
  sampleRate: number
}

interface SherpaOfflineTtsHandle {
  sampleRate: number
  generate(request: { text: string; sid: number; speed: number }): SherpaGeneratedAudio
}

/** sherpa-onnx-node 的最小结构（原生模块；不提供 .d.ts，仅运行时 require） */
export interface SherpaModule {
  OfflineTts: new (config: SherpaTtsConfig) => SherpaOfflineTtsHandle
}

/** 目录内查找 VITS 主模型：优先 model.onnx，其次首个 *.onnx */
function findOnnxFile(dir: string): string | null {
  const preferred = join(dir, 'model.onnx')
  if (existsSync(preferred)) return preferred
  try {
    const match = readdirSync(dir).find((file) => file.toLowerCase().endsWith('.onnx'))
    return match === undefined ? null : join(dir, match)
  } catch {
    return null
  }
}

/** 模型激活判定：返回可用的模型目录；未就绪返回 null（服务层据此回退 SAPI） */
export function findSherpaModelDir(modelsDir: string): string | null {
  for (const name of SHERPA_MODEL_DIR_NAMES) {
    const dir = join(modelsDir, name)
    if (!existsSync(dir)) continue
    if (!existsSync(join(dir, 'tokens.txt'))) continue
    if (findOnnxFile(dir) === null) continue
    return dir
  }
  return null
}

/** 解析 vits 配置（lexicon.txt 可选）；缺文件抛错 */
export function resolveSherpaVitsConfig(modelDir: string): SherpaVitsConfig {
  const model = findOnnxFile(modelDir)
  if (model === null) throw new Error('sherpa tts model not found')
  const tokens = join(modelDir, 'tokens.txt')
  if (!existsSync(tokens)) throw new Error('sherpa tts tokens not found')
  const lexicon = join(modelDir, 'lexicon.txt')
  return existsSync(lexicon) ? { model, tokens, lexicon } : { model, tokens }
}

/**
 * 16-bit PCM WAV 编码器（单声道）：44 字节 RIFF 头 + 小端 int16 采样。
 * 采样裁剪到 [-1,1]；1 → 32767，-1 → -32768（非对称抬升避免溢出）。
 */
export function encodeWav16(samples: Float32Array, sampleRate: number): Buffer {
  const dataSize = samples.length * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16) // fmt chunk size
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28) // byte rate = rate * channels * bytes
  buf.writeUInt16LE(2, 32) // block align
  buf.writeUInt16LE(16, 34) // bits per sample
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i] ?? 0))
    buf.writeInt16LE(Math.round(value < 0 ? value * 0x8000 : value * 0x7fff), 44 + i * 2)
  }
  return buf
}

export interface SherpaProviderDeps {
  /** 模型根目录（<userData>/models 或 resources/models） */
  modelsDir: string
  /** ffprobe.exe 绝对路径（durationMs 探测；失败回退采样数换算） */
  ffprobeBin: string
  /** 测试注入：动态加载原生模块（默认 createRequire('sherpa-onnx-node')） */
  loadModule?: () => unknown
  /** 测试注入：wav 时长探测（默认 ffprobe） */
  probe?: (wavPath: string) => Promise<number>
}

/**
 * 默认加载器：在函数内惰性 require，避免打包/启动阶段因原生模块缺失而崩溃；
 * 主进程为 CJS 输出时 `__filename` 可用；ESM（如 vitest）下回退 cwd 锚点。
 */
function defaultLoadModule(): unknown {
  let requireFrom: NodeRequire
  try {
    requireFrom = createRequire(__filename)
  } catch {
    requireFrom = createRequire(join(process.cwd(), 'package.json'))
  }
  return requireFrom('sherpa-onnx-node') as unknown
}

export function createSherpaProvider(deps: SherpaProviderDeps): TtsProvider {
  const loadModule = deps.loadModule ?? defaultLoadModule
  const probe = deps.probe ?? ((wavPath: string) => probeDurationMs(deps.ffprobeBin, wavPath))

  return {
    id: 'sherpa',
    async synthesize(text: string, opts: TtsSynthesizeOptions): Promise<TtsResult> {
      const modelDir = findSherpaModelDir(deps.modelsDir)
      if (modelDir === null) throw new Error('sherpa tts model not found')
      const vits = resolveSherpaVitsConfig(modelDir)

      let moduleTyped: SherpaModule
      try {
        moduleTyped = loadModule() as SherpaModule
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        throw new Error(`sherpa-onnx-node unavailable: ${message}`)
      }

      let audio: SherpaGeneratedAudio
      try {
        const tts = new moduleTyped.OfflineTts({
          model: { vits },
          numThreads: 1
        })
        audio = tts.generate({ text, sid: 0, speed: 1 })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        throw new Error(`sherpa tts failed: ${message}`)
      }
      if (!(audio.samples instanceof Float32Array) || audio.samples.length === 0) {
        throw new Error('sherpa tts returned no audio')
      }
      const sampleRate = audio.sampleRate > 0 ? audio.sampleRate : 22050

      await mkdir(dirname(opts.wavPath), { recursive: true })
      await writeFile(opts.wavPath, encodeWav16(audio.samples, sampleRate))

      const fallback = Math.max(0, Math.round((audio.samples.length / sampleRate) * 1000))
      let durationMs: number
      try {
        durationMs = await probe(opts.wavPath)
      } catch {
        durationMs = fallback
      }
      return { wavPath: opts.wavPath, durationMs }
    }
  }
}
