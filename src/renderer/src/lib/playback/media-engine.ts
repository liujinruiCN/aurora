import type { MediaSource, PlaybackClock, PlaybackState } from './types'

/** 引擎支持的播放速率区间 */
export const MIN_PLAYBACK_RATE = 0.5
export const MAX_PLAYBACK_RATE = 2

/** load 等待 loadedmetadata 的超时（毫秒） */
export const LOAD_TIMEOUT_MS = 10_000

/** timeupdate 订阅回调的最小间隔（毫秒） */
export const TIMEUPDATE_THROTTLE_MS = 250

export interface MediaEngineOptions {
  /**
   * 注入媒体元素工厂（测试用）。
   * 默认按 hasVideo 创建 <video> / <audio>，并置 preload='auto'。
   */
  createElement?: (hasVideo: boolean) => HTMLMediaElement
}

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

function defaultCreateElement(hasVideo: boolean): HTMLMediaElement {
  const el = document.createElement(hasVideo ? 'video' : 'audio')
  el.preload = 'auto'
  return el
}

/**
 * E1：基于 HTMLMediaElement 的播放时钟。
 * - preservesPitch=true（倍速不变调），rate clamp 到 [0.5, 2]
 * - load 等待 loadedmetadata，10s 超时 reject 并释放监听
 * - subscribe 在 play/pause/ended 与节流后的 timeupdate（>=250ms）时回调
 * - dispose 摘除监听、停止播放并清空 src
 */
export function createMediaEngine(options: MediaEngineOptions = {}): PlaybackClock {
  const createElement = options.createElement ?? defaultCreateElement

  let el: HTMLMediaElement | null = null
  let source: MediaSource | null = null
  let rate = 1
  let volume = 1
  let disposed = false
  const subscribers = new Set<(state: PlaybackState) => void>()

  let tickTimer: ReturnType<typeof setTimeout> | null = null
  let lastTickAt = 0

  const emit = (): void => {
    if (disposed || !el) return
    const state: PlaybackState = { playing: !el.paused && !el.ended, ended: Boolean(el.ended) }
    for (const cb of [...subscribers]) cb(state)
  }

  const clearTickTimer = (): void => {
    if (tickTimer !== null) {
      clearTimeout(tickTimer)
      tickTimer = null
    }
  }

  // timeupdate 节流：>=250ms 直接回调；否则安排一个尾部定时器补齐最后一次
  const onTimeUpdate = (): void => {
    const elapsed = Date.now() - lastTickAt
    if (elapsed >= TIMEUPDATE_THROTTLE_MS) {
      lastTickAt = Date.now()
      clearTickTimer()
      emit()
      return
    }
    if (tickTimer === null) {
      tickTimer = setTimeout(() => {
        tickTimer = null
        lastTickAt = Date.now()
        emit()
      }, TIMEUPDATE_THROTTLE_MS - elapsed)
    }
  }

  const attachListeners = (element: HTMLMediaElement): void => {
    element.addEventListener('play', emit)
    element.addEventListener('pause', emit)
    element.addEventListener('ended', emit)
    element.addEventListener('timeupdate', onTimeUpdate)
  }

  const detachListeners = (element: HTMLMediaElement): void => {
    element.removeEventListener('play', emit)
    element.removeEventListener('pause', emit)
    element.removeEventListener('ended', emit)
    element.removeEventListener('timeupdate', onTimeUpdate)
  }

  /** 释放当前元素：先摘监听（避免销毁后回调外溢），再停止播放并清空 src */
  const releaseElement = (): void => {
    clearTickTimer()
    lastTickAt = 0
    const element = el
    el = null
    if (!element) return
    detachListeners(element)
    try {
      element.pause()
    } catch {
      // 元素已不可用时忽略
    }
    element.removeAttribute('src')
    try {
      element.load()
    } catch {
      // 空源 load() 在部分实现中会抛错，忽略
    }
    element.remove()
  }

  /** 隐藏挂到文档：便于 DevTools/CDP 观测（volume/src）并让媒体元素生命周期跟随页面 */
  const mount = (element: HTMLMediaElement): void => {
    element.hidden = true
    document.body?.appendChild(element)
  }

  /** 等待 loadedmetadata；结束时（成功/失败/超时）移除临时监听并清定时器 */
  const waitForMetadata = (element: HTMLMediaElement, url: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const cleanup = (): void => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        element.removeEventListener('loadedmetadata', onLoaded)
        element.removeEventListener('error', onError)
      }
      const onLoaded = (): void => {
        if (settled) return
        settled = true
        cleanup()
        resolve()
      }
      const onError = (): void => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error(`media load failed: ${url}`))
      }
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error(`media load timeout after ${LOAD_TIMEOUT_MS}ms: ${url}`))
      }, LOAD_TIMEOUT_MS)
      element.addEventListener('loadedmetadata', onLoaded)
      element.addEventListener('error', onError)
    })

  const durationOf = (): number => {
    if (source && source.info.durationMs > 0) return source.info.durationMs / 1000
    if (el && Number.isFinite(el.duration) && el.duration > 0) return el.duration
    return 0
  }

  const load = async (src: MediaSource): Promise<void> => {
    if (disposed) throw new Error('playback clock disposed')
    releaseElement()
    const element = createElement(src.info.hasVideo)
    el = element
    source = src
    mount(element)
    element.preservesPitch = true
    element.defaultPlaybackRate = rate
    element.playbackRate = rate
    element.volume = volume
    attachListeners(element)
    element.src = src.url
    const ready = waitForMetadata(element, src.url)
    element.load()
    try {
      await ready
    } catch (error) {
      // 超时/失败后释放元素，避免残留监听与半初始化状态
      if (el === element) releaseElement()
      throw error
    }
  }

  const play = async (): Promise<void> => {
    if (!el) throw new Error('playback clock: no media loaded')
    await el.play()
  }

  const pause = (): void => {
    el?.pause()
  }

  const seek = (sec: number): void => {
    if (!el) return
    const limit = durationOf()
    const target = clamp(Number.isFinite(sec) ? sec : 0, 0, limit > 0 ? limit : Number.POSITIVE_INFINITY)
    el.currentTime = target
  }

  const setRate = (next: number): void => {
    rate = clamp(Number.isFinite(next) ? next : 1, MIN_PLAYBACK_RATE, MAX_PLAYBACK_RATE)
    if (el) {
      el.preservesPitch = true
      el.playbackRate = rate
    }
  }

  const setVolume = (next: number): void => {
    volume = clamp(Number.isFinite(next) ? next : 1, 0, 1)
    if (el) el.volume = volume
  }

  const getPosition = (): number => {
    if (!el || !Number.isFinite(el.currentTime)) return 0
    return el.currentTime
  }

  const getDuration = (): number => durationOf()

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
    source = null
    releaseElement()
  }

  return {
    engine: 'media',
    ratePitchNote: null,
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
