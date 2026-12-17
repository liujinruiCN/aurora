import type { PlaybackEngine } from './media'

const CONTAINER_ALLOWLIST = new Set(['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'mp4', 'webm', 'mov', 'aac'])
const CODEC_ALLOWLIST = new Set(['mp3', 'aac', 'flac', 'opus', 'vorbis', 'pcm_s16le', 'pcm_s24le', 'alac'])

export const MEDIA_ENGINE_ALLOWLIST = {
  containers: CONTAINER_ALLOWLIST,
  codecs: CODEC_ALLOWLIST
} as const

const MIME_BY_CONTAINER: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg; codecs=opus',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  webm: 'audio/webm',
  mov: 'audio/mp4',
  aac: 'audio/aac'
}

/**
 * 选择播放引擎：容器/编码在 allowlist 且 canPlayType 非空 → 'media'；否则 'pcm'。
 * 未知编码保守走 pcm；alac 以 canPlayType('audio/mp4; codecs="alac"') 实测为准。
 */
export function recommendEngine(
  container: string,
  audioCodec: string | null,
  canPlayType: (type: string) => string
): PlaybackEngine {
  const c = container.toLowerCase().split('.').pop() ?? container.toLowerCase()
  if (!CONTAINER_ALLOWLIST.has(c)) return 'pcm'
  const mime = MIME_BY_CONTAINER[c] ?? 'audio/mpeg'
  const probeType = audioCodec === 'alac' ? 'audio/mp4; codecs="alac"' : mime
  const codecKnown = !audioCodec || CODEC_ALLOWLIST.has(audioCodec)
  return codecKnown && canPlayType(probeType) !== '' ? 'media' : 'pcm'
}
