import type { MediaInfo } from '@shared/media'

/** 订阅回调收到的最小播放状态 */
export interface PlaybackState {
  playing: boolean
  ended: boolean
}

/** 待播放媒体：url 为调用方转换好的 aurora-media:// URL（自定义协议由主进程服务） */
export interface MediaSource {
  path: string
  url: string
  info: MediaInfo
}

/**
 * 播放时钟抽象（E1 媒体元素 / E2 PCM 引擎共用）。
 * 时间单位一律为秒；rate clamp 到 [0.5, 2] 由实现负责。
 */
export interface PlaybackClock {
  readonly engine: 'media' | 'pcm'
  /** E1 不变调 → null；E2 变调 → 'pcm-varispeed'（文案由 UI 层查表） */
  readonly ratePitchNote: 'pcm-varispeed' | null
  load(src: MediaSource): Promise<void>
  play(): Promise<void>
  pause(): void
  seek(sec: number): void
  setRate(rate: number): void
  /** 音量 0..1（NaN → 1，实现负责 clamp）；对后续调度同样生效 */
  setVolume(volume: number): void
  getPosition(): number
  getDuration(): number
  subscribe(cb: (state: PlaybackState) => void): () => void
  dispose(): void
}
