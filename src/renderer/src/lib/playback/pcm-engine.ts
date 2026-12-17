import type { PcmResult } from '@shared/media'
import type { MediaSource, PlaybackClock, PlaybackState } from './types'
import { MIN_PLAYBACK_RATE, MAX_PLAYBACK_RATE } from './media-engine'

/** PCM 解码依赖：把文件解码为目标采样率下的交错 f32le 立体声（走主进程 IPC） */
export type PcmDecode = (path: string, targetSampleRate: number) => Promise<PcmResult>

export interface PcmEngineOptions {
  /** 注入 AudioContext（测试用）；缺省时在首次 load 时惰性创建 */
  audioContext?: AudioContext
  decode: PcmDecode
}

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

const createDefaultContext = (): AudioContext => {
  const ctor = (globalThis as unknown as { AudioContext?: new () => AudioContext }).AudioContext
  if (!ctor) throw new Error('playback clock: AudioContext unavailable')
  return new ctor()
}

/**
 * E2：基于 AudioContext + AudioBufferSourceNode 的播放时钟。
 * - AudioBufferSourceNode.playbackRate 倍速会改变音高 → ratePitchNote='pcm-varispeed'
 * - 位置 = anchor + (ctx.currentTime - anchorCtxTime) * rate，暂停冻结，clamp 到解码缓冲时长
 * - play/seek/setRate 重建 source（旧 source stop+disconnect）；generation 计数忽略旧 onended
 * - 自然结束（当前 generation 的 onended）是权威信号：位置精确停在 duration，
 *   只发一次 { playing:false, ended:true }，seek 复位
 * - load 用 loadGeneration token：并发 load 时旧解码结果不会覆盖更新的 load
 */
export function createPcmEngine(options: PcmEngineOptions): PlaybackClock {
  const decode = options.decode

  let ctx: AudioContext | null = options.audioContext ?? null
  let buffer: AudioBuffer | null = null
  let source: AudioBufferSourceNode | null = null
  /** 共享音量节点：惰性创建，所有 source 经 gain → destination */
  let gain: GainNode | null = null
  let volume = 1
  let durationSec = 0
  let rate = 1
  /** 逻辑位置（秒），与 anchorCtxTime 配对作为位置推演基准 */
  let anchor = 0
  let anchorCtxTime = 0
  let playing = false
  let ended = false
  let generation = 0
  let loadGeneration = 0
  let disposed = false
  const subscribers = new Set<(state: PlaybackState) => void>()

  const emit = (): void => {
    if (disposed) return
    const state: PlaybackState = { playing, ended }
    for (const cb of [...subscribers]) cb(state)
  }

  const ensureContext = (): AudioContext => {
    if (ctx) return ctx
    ctx = createDefaultContext()
    return ctx
  }

  /** 惰性创建共享 GainNode（属主 AudioContext）；音量取当前 volume */
  const ensureGain = (): GainNode => {
    if (!ctx) throw new Error('playback clock: no media loaded')
    if (!gain) {
      gain = ctx.createGain()
      gain.gain.value = volume
      gain.connect(ctx.destination)
    }
    return gain
  }

  /** 播放中位置的未钳制值；暂停时即冻结的 anchor */
  const rawPosition = (): number =>
    playing && ctx ? anchor + (ctx.currentTime - anchorCtxTime) * rate : anchor

  const getPosition = (): number => {
    const limit = durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY
    return clamp(rawPosition(), 0, limit)
  }

  /** 停止并断开当前 source；generation 递增使旧 onended 失效 */
  const stopSource = (): void => {
    const node = source
    source = null
    generation += 1
    if (!node) return
    node.onended = null
    try {
      node.stop()
    } catch {
      // 未 start 或已停止时忽略
    }
    try {
      node.disconnect()
    } catch {
      // 已断开时忽略
    }
  }

  const handleSourceEnded = (nodeGeneration: number, node: AudioBufferSourceNode): void => {
    if (disposed || nodeGeneration !== generation || !playing) return
    // 自然结束是权威信号：当前 generation 结束即视为播完，冻结点精确停在 duration
    node.onended = null
    anchor = durationSec > 0 ? durationSec : getPosition()
    playing = false
    ended = true
    if (source === node) source = null
    try {
      node.disconnect()
    } catch {
      // 已断开时忽略
    }
    emit()
  }

  /** 从逻辑位置 fromSec 建新 source 播放（调用方负责先停旧 source） */
  const schedule = (fromSec: number): void => {
    if (!ctx || !buffer) throw new Error('playback clock: no media loaded')
    const context = ctx
    const audioBuffer = buffer
    generation += 1
    const nodeGeneration = generation
    const node = context.createBufferSource()
    node.buffer = audioBuffer
    node.playbackRate.value = rate
    node.onended = () => handleSourceEnded(nodeGeneration, node)
    node.connect(ensureGain())
    source = node
    const offset = clamp(fromSec, 0, Number.isFinite(audioBuffer.duration) ? audioBuffer.duration : fromSec)
    node.start(0, offset)
  }

  const toAudioBuffer = (context: AudioContext, result: PcmResult): AudioBuffer => {
    // IPC 约定为立体声交错 f32le；防御性支持单声道
    const channels = result.channels === 1 ? 1 : 2
    const interleaved = new Float32Array(result.data)
    const frames = channels === 1 ? interleaved.length : Math.floor(interleaved.length / 2)
    const sampleRate = result.sampleRate > 0 ? result.sampleRate : context.sampleRate
    const audioBuffer = context.createBuffer(channels, Math.max(1, frames), sampleRate)
    for (let ch = 0; ch < channels; ch += 1) {
      const channelData = new Float32Array(frames)
      for (let i = 0; i < frames; i += 1) channelData[i] = interleaved[i * channels + ch] ?? 0
      audioBuffer.copyToChannel(channelData, ch, 0)
    }
    return audioBuffer
  }

  const load = async (src: MediaSource): Promise<void> => {
    if (disposed) throw new Error('playback clock disposed')
    const context = ensureContext()
    // 重新加载：停旧 source、复位 anchor/ended；token 让并发 load 中先完成的旧解码失效
    const token = ++loadGeneration
    stopSource()
    playing = false
    ended = false
    buffer = null
    anchor = 0
    anchorCtxTime = context.currentTime
    durationSec = 0
    const result = await decode(src.path, context.sampleRate)
    if (token !== loadGeneration || disposed) return
    const decoded = toAudioBuffer(context, result)
    buffer = decoded
    // 解码缓冲是播放时长的唯一真相；info.durationMs 不作为本引擎的时长来源
    durationSec = decoded.duration
  }

  const play = async (): Promise<void> => {
    if (disposed) throw new Error('playback clock disposed')
    if (!buffer || !ctx) throw new Error('playback clock: no media loaded')
    if (ctx.state === 'suspended') {
      await ctx.resume()
      if (disposed) throw new Error('playback clock disposed')
    }
    if (playing) return
    // 与 HTMLMediaElement 一致：结束后再 play 从头开始
    if (ended) {
      anchor = 0
      ended = false
    }
    anchorCtxTime = ctx.currentTime
    playing = true
    schedule(anchor)
    emit()
  }

  const pause = (): void => {
    if (!playing) return
    anchor = getPosition()
    playing = false
    stopSource()
    emit()
  }

  const seek = (sec: number): void => {
    const target = Number.isFinite(sec) ? sec : 0
    if (!ctx || !buffer) {
      anchor = Math.max(0, target)
      return
    }
    const limit = durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY
    const clamped = clamp(target, 0, limit)
    ended = false
    if (playing) {
      // 暂停→重排：停旧 source 并从新位置起播
      playing = false
      stopSource()
      anchor = clamped
      anchorCtxTime = ctx.currentTime
      playing = true
      schedule(clamped)
      return
    }
    anchor = clamped
    anchorCtxTime = ctx.currentTime
  }

  const setRate = (next: number): void => {
    const nextRate = clamp(Number.isFinite(next) ? next : 1, MIN_PLAYBACK_RATE, MAX_PLAYBACK_RATE)
    if (nextRate === rate) return
    if (playing && ctx) {
      // 先以旧 rate 冻结位置，再按新 rate 从该位置重排
      anchor = getPosition()
      anchorCtxTime = ctx.currentTime
      rate = nextRate
      stopSource()
      schedule(anchor)
      return
    }
    rate = nextRate
  }

  const setVolume = (next: number): void => {
    volume = clamp(Number.isFinite(next) ? next : 1, 0, 1)
    if (gain) gain.gain.value = volume
  }

  const getDuration = (): number => durationSec

  const subscribe = (cb: (state: PlaybackState) => void): (() => void) => {
    subscribers.add(cb)
    return () => {
      subscribers.delete(cb)
    }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    subscribers.clear()
    playing = false
    stopSource()
    buffer = null
    const gainNode = gain
    gain = null
    if (gainNode) {
      try {
        gainNode.disconnect()
      } catch {
        // 已断开时忽略
      }
    }
    const context = ctx
    ctx = null
    if (context) {
      try {
        const closing: unknown = context.close()
        if (closing && typeof (closing as Promise<void>).catch === 'function') {
          ;(closing as Promise<void>).catch(() => {})
        }
      } catch {
        // 已关闭时忽略
      }
    }
  }

  return {
    engine: 'pcm',
    ratePitchNote: 'pcm-varispeed',
    load,
    play,
    pause,
    seek,
    setRate,
    setVolume,
    getPosition,
    getDuration,
    subscribe,
    dispose
  }
}
