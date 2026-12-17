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

export const DEFAULT_PEAKS_BUCKETS = 1200
