import type { MediaInfo } from '@shared/media'
import { recommendEngine } from '@shared/engine-select'
import type { PlaybackClock } from './types'
import { createMediaEngine } from './media-engine'
import { createPcmEngine, type PcmDecode } from './pcm-engine'

export interface CreateClockDeps {
  info: MediaInfo
  /** 容器/编码能力探测，通常为 `(t) => new Audio().canPlayType(t)` */
  canPlayType: (type: string) => string
  /** 注入媒体元素工厂（测试用）；仅 media 分支使用 */
  createMediaElement?: () => HTMLMediaElement
  /** PCM 引擎依赖：audioContext 可注入（测试用），decode 走主进程 IPC */
  pcm: { audioContext?: AudioContext; decode: PcmDecode }
}

/**
 * 按 recommendEngine 的决策惰性构造播放时钟：
 * 'media' → E1 媒体元素引擎；'pcm' → E2 PCM 调度引擎（AudioContext 延至首次 load 才创建）。
 */
export function createClock(deps: CreateClockDeps): PlaybackClock {
  const decision = recommendEngine(deps.info.container, deps.info.audioCodec, deps.canPlayType)
  if (decision === 'media') {
    const createElement = deps.createMediaElement
    return createMediaEngine(createElement ? { createElement: () => createElement() } : {})
  }
  return createPcmEngine({ audioContext: deps.pcm.audioContext, decode: deps.pcm.decode })
}
