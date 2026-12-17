import { create } from 'zustand'
import type { MediaInfo } from '@shared/media'
import { toMediaUrl } from '@shared/media-url'
import type { TranscriptDoc } from '@shared/transcript'
import { interpolateWords } from '@shared/transcript/interpolate'
import { parseJson } from '@shared/transcript/parse-json'
import { parseSrt } from '@shared/transcript/parse-srt'
import { parseVtt } from '@shared/transcript/parse-vtt'
import { createClock } from '../lib/playback/create-clock'
import { MAX_PLAYBACK_RATE, MIN_PLAYBACK_RATE } from '../lib/playback/media-engine'
import type { MediaSource, PlaybackClock } from '../lib/playback/types'

export type DisplayMode = 'karaoke' | 'line' | 'scroll'

export interface PlayerState {
  media: MediaSource | null
  info: MediaInfo | null
  doc: TranscriptDoc | null
  peaks: number[]
  clock: PlaybackClock | null
  playing: boolean
  rate: number
  volume: number
  offsetMs: number
  displayMode: DisplayMode
  fontSize: number
  scrollSpeed: number
  /** 专注模式：隐藏波形/控制栏/显示控制栏，Esc 退出。 */
  focusMode: boolean
  /** 词编辑选中项（全局词索引，与舞台 data-wi 一致）；null = 未选中。 */
  selectedWordIndex: number | null
  loading: boolean
  error: string | null
  engineNote: 'pcm-varispeed' | null
  /** 练习完成闪示：练习上报完成（≥80%）后置 true，页面展示 3s 内联徽标后清除。 */
  practiceFlash: boolean

  /**
   * 打开媒体：probe → peaks → createClock → 触发 load（不阻塞等待元数据）。
   * 返回 true = info/peaks/clock 已建立；失败（或已被更新的 open 取代）返回 false，错误写入 error。
   */
  openFile(path: string): Promise<boolean>
  /** 导入转写：接受 TranscriptDoc，或按 .srt/.vtt/.json 后缀嗅探并解析文件路径；返回是否成功装载 */
  openTranscript(input: string | TranscriptDoc): Promise<boolean>
  toggle(): Promise<void>
  seekBy(deltaSec: number): void
  seek(sec: number): void
  setRate(rate: number): void
  setVolume(volume: number): void
  setOffset(offsetMs: number): void
  setDisplayMode(mode: DisplayMode): void
  setFontSize(fontSize: number): void
  setScrollSpeed(speed: number): void
  setFocusMode(focus: boolean): void
  /** 选中/清空词编辑目标；null 关闭编辑器。 */
  selectWord(wordIndex: number | null): void
  attachTranscriptDoc(doc: TranscriptDoc): void
  flashPractice(): void
  clearPracticeFlash(): void
  /** 写入/清除错误条文案（拖放无效路径等 UI 级错误） */
  setError(message: string | null): void
  clearError(): void
  /**
   * 清空媒体态（释放 clock/订阅，复位播放与加载标志，清 media/info/peaks/engineNote/error）；
   * doc/正文保留——「仅打开提词器」与文本路径换媒后仍可无媒体练习。
   */
  clearMedia(): void
  dispose(): void
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err))

const clampRate = (rate: number): number =>
  Math.min(Math.max(Number.isFinite(rate) ? rate : 1, MIN_PLAYBACK_RATE), MAX_PLAYBACK_RATE)

const clamp01 = (value: number): number => Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 1)

/**
 * 播放器唯一真相源（Plan 2 §5.3/§5.4）。
 * openFile 规则：loading 同步置 true；load 不阻塞调用方（jsdom 不派发 loadedmetadata）；
 * openGeneration 保证只有最新一次 open 能写状态（与 PCM 引擎的 loadGeneration 同规则）。
 */
export const usePlayerStore = create<PlayerState>((set, get) => {
  let openGeneration = 0
  let detachClock: (() => void) | null = null

  return {
    media: null,
    info: null,
    doc: null,
    peaks: [],
    clock: null,
    playing: false,
    rate: 1,
    volume: 1,
    offsetMs: 0,
    displayMode: 'karaoke',
    fontSize: 32,
    scrollSpeed: 1,
    focusMode: false,
    selectedWordIndex: null,
    loading: false,
    error: null,
    engineNote: null,
    practiceFlash: false,

    async openFile(path) {
      const generation = ++openGeneration
      // 裁定 6：每次 open 重建 clock，先释放上一个
      detachClock?.()
      detachClock = null
      get().clock?.dispose()
      set({
        loading: true,
        error: null,
        media: null,
        info: null,
        peaks: [],
        clock: null,
        playing: false,
        engineNote: null
      })

      try {
        const info = await window.aurora.media.probe(path)
        if (generation !== openGeneration) return false
        const peaksResult = await window.aurora.media.peaks(path)
        if (generation !== openGeneration) return false

        const audioEl = document.createElement('audio')
        const clock = createClock({
          info,
          canPlayType: (type) => audioEl.canPlayType(type),
          pcm: { decode: (p, rate) => window.aurora.media.decodePcm(p, rate) }
        })
        const media: MediaSource = { path, url: toMediaUrl(path), info }

        detachClock = clock.subscribe((state) => {
          if (get().clock !== clock) return
          if (state.playing !== get().playing) set({ playing: state.playing })
        })
        clock.setRate(get().rate)
        clock.setVolume(get().volume)

        set({
          media,
          info,
          peaks: peaksResult.peaks,
          clock,
          playing: false,
          engineNote: clock.ratePitchNote,
          error: null
        })

        // 不 await load：媒体元数据在 jsdom 中永不就绪；只有最新 generation 能落地状态
        void clock
          .load(media)
          .then(() => {
            if (generation !== openGeneration || get().clock !== clock) return
            set({ loading: false })
          })
          .catch((err: unknown) => {
            if (generation !== openGeneration || get().clock !== clock) return
            set({ error: errorMessage(err), loading: false })
          })
        return true
      } catch (err) {
        if (generation !== openGeneration) return false
        set({ error: errorMessage(err), loading: false })
        return false
      }
    },

    async openTranscript(input) {
      // P14：所有导入入口的唯一收口——解析后统一补伪词级时间（interpolateWords 对
      // 已有词的 segment 原样透传，json 保留原词，srt/vtt 获得按字符比例的伪词）。
      if (typeof input !== 'string') {
        set({ doc: interpolateWords(input), error: null, selectedWordIndex: null })
        return true
      }
      const ext = input.toLowerCase().split('.').pop() ?? ''
      try {
        const text = await window.aurora.transcript.read(input)
        const parsed = ext === 'json' ? parseJson(text) : ext === 'vtt' ? parseVtt(text) : ext === 'srt' ? parseSrt(text) : null
        if (!parsed) throw new Error(`unsupported transcript format: ${ext || '(none)'}`)
        set({ doc: interpolateWords(parsed), error: null, selectedWordIndex: null })
        return true
      } catch (err) {
        set({ error: errorMessage(err) })
        return false
      }
    },

    async toggle() {
      const { clock, playing } = get()
      if (!clock) return
      if (playing) {
        clock.pause()
        set({ playing: false })
        return
      }
      try {
        await clock.play()
        if (get().clock === clock) set({ playing: true })
      } catch (err) {
        if (get().clock === clock) set({ error: errorMessage(err) })
      }
    },

    seekBy(deltaSec) {
      const { clock } = get()
      if (!clock) return
      clock.seek(clock.getPosition() + deltaSec)
    },

    seek(sec) {
      get().clock?.seek(sec)
    },

    setRate(rate) {
      const next = clampRate(rate)
      get().clock?.setRate(next)
      set({ rate: next })
    },

    setVolume(volume) {
      const next = clamp01(volume)
      get().clock?.setVolume(next)
      set({ volume: next })
    },

    setOffset(offsetMs) {
      set({ offsetMs: Number.isFinite(offsetMs) ? offsetMs : 0 })
    },

    setDisplayMode(mode) {
      set({ displayMode: mode })
    },

    setFontSize(fontSize) {
      if (!Number.isFinite(fontSize)) return
      set({ fontSize: Math.min(Math.max(fontSize, 12), 120) })
    },

    setScrollSpeed(speed) {
      if (!Number.isFinite(speed)) return
      set({ scrollSpeed: Math.min(Math.max(speed, 0.25), 4) })
    },

    setFocusMode(focus) {
      set({ focusMode: focus })
    },

    selectWord(wordIndex) {
      set({ selectedWordIndex: wordIndex })
    },

    attachTranscriptDoc(doc) {
      // 换文档后旧索引失效，选中态一并清空（编辑器随之关闭）
      set({ doc, selectedWordIndex: null })
    },

    flashPractice() {
      set({ practiceFlash: true })
    },

    clearPracticeFlash() {
      set({ practiceFlash: false })
    },

    setError(message) {
      set({ error: message })
    },

    clearError() {
      set({ error: null })
    },

    clearMedia() {
      // 与 dispose 同规则失效在途 open；clock 订阅先解绑再 dispose，避免回调触碰已清状态
      openGeneration += 1
      detachClock?.()
      detachClock = null
      get().clock?.dispose()
      set({
        media: null,
        info: null,
        peaks: [],
        clock: null,
        playing: false,
        loading: false,
        engineNote: null,
        error: null
      })
    },

    dispose() {
      openGeneration += 1
      detachClock?.()
      detachClock = null
      get().clock?.dispose()
      set({
        media: null,
        info: null,
        peaks: [],
        clock: null,
        playing: false,
        loading: false,
        engineNote: null,
        error: null
      })
    }
  }
})
