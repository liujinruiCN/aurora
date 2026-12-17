export type PlaybackEngine = 'media' | 'pcm'

export interface MediaInfo {
  path: string
  durationMs: number
  hasAudio: boolean
  hasVideo: boolean
  audioCodec: string | null
  container: string
  sampleRate: number | null
  bitDepth: number | null
  engineHint: PlaybackEngine
}

/** peaks 为 0..1 RMS，默认 1200 桶 */
export interface PeaksResult {
  peaks: number[]
  durationMs: number
}

/** decodePcm 结果：立体声（2 声道）交错 f32le PCM */
export interface PcmResult {
  sampleRate: number
  channels: number
  data: ArrayBuffer
}

export const DEFAULT_PEAKS_BUCKETS = 1200
