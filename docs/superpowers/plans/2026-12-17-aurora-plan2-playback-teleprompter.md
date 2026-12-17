# Aurora 计划 2：播放引擎（E1/E2）+ 提词器三模式

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付可用的提词器：打开任意音频/视频媒体，E1（Chromium 原生）与 E2（ffmpeg 解码 PCM）双引擎播放，卡拉 OK/逐行/滚动三模式跟播，偏移校准与逐词重计时，SRT/VTT/JSON 导入导出，练习时长上报（≥80% 记为完成）。

**Architecture:** 内部二进制（ffmpeg/ffprobe）由脚本置入 `resources/bin`，主进程 `MediaService` 负责探测/解码 PCM/波形峰值，渲染层 `PlaybackClock` 抽象统一两种引擎时钟；提词渲染全部由同一时钟 + 二分时间轴驱动；转写模型与解析器放 `src/shared`（Plan 3 识别输出复用）。

**Tech Stack:** 沿用 Plan 1 栈；新增无 npm 依赖（E2 用原生 AudioBuffer/AudioContext，波形用 canvas）。

**Spec:** `docs/superpowers/specs/2026-12-17-aurora-design.md`（§5.3/5.4/5.7）

## Global Constraints

- Windows x64；二进制不进版本库（gitignore），由脚本获取；`AURORA_USER_DATA` 等测试钩子沿用 Plan 1 惯例。
- 渲染层仅经 `window.aurora`；spawn 一律参数数组；媒体只读访问。
- 音频质量：E2 解码 f32、目标采样率由渲染层给定（≤源采样率时用 soxr 重采样）；E2 倍速变调需在 UI 明示；E1 用 `preservesPitch`。
- 时间单位：秒（float），存储毫秒整型（`durationMs` 等）。
- 文案全走 i18n（新增 `teleprompter.*` 命名空间，zh/en 键对等，parity 测试自动覆盖）。
- 颜色仅令牌类；动效 ≤240ms；提交沿用 Conventional Commits，每 Task 一提交。
- 既有测试不得破坏（当前 25 个单测 + 1 e2e 必须保持绿）。

---

## 文件结构总览（本计划结束时新增/修改）

```
scripts/fetch-bins.mjs                     # 下载 ffmpeg/ffprobe → resources/bin（不进库）
resources/bin/README.md                    # 修改：来源与版本说明
src/main/services/bins.ts                  # 二进制解析 + 存在性/版本自检
src/main/services/media.ts                 # probe / peaks / decodePcm（spawn ffmpeg）
src/main/services/practice.ts              # 练习记录追加（records/practice.json）
src/main/ipc.ts                            # 修改：bindMedia/bindPractice/bindAppOpenFile
src/main/index.ts                          # 修改：AURORA_OPEN_FILE 广播
src/shared/media.ts                        # MediaInfo/EngineHint/PeaksResult 类型
src/shared/transcript.ts                   # TranscriptDoc/Word/Segment + 查找工具
src/shared/transcript/parse-srt.ts|parse-vtt.ts|parse-json.ts|writer.ts|interpolate.ts
src/shared/engine-select.ts                # 引擎选择启发式（纯函数）
src/shared/ipc.ts                          # 修改：新通道 + AuroraApi 扩展
src/preload/index.ts / index.d.ts          # 修改：暴露 media/practice/onOpenFile
src/renderer/src/lib/playback/types.ts     # PlaybackClock/MediaSource 接口
src/renderer/src/lib/playback/media-engine.ts   # E1
src/renderer/src/lib/playback/pcm-engine.ts     # E2
src/renderer/src/lib/playback/create-clock.ts   # 引擎选择与实例化
src/renderer/src/lib/playback/format.ts    # 时长/倍速格式化
src/renderer/src/components/player/waveform.tsx     # canvas 波形+进度+点按 seek
src/renderer/src/components/player/transport.tsx    # 播放/暂停/±5s/进度/音量/倍速
src/renderer/src/components/teleprompter/stage.tsx  # 舞台（滚动容器+模式渲染）
src/renderer/src/components/teleprompter/karaoke-text.tsx
src/renderer/src/components/teleprompter/calibration-bar.tsx
src/renderer/src/components/teleprompter/import-export.tsx
src/renderer/src/modules/teleprompter/page.tsx      # 真实页面（替换占位）
src/renderer/src/state/player.ts                    # zustand：媒体/时钟/显示偏好
src/renderer/src/locales/zh-CN.ts / en-US.ts        # 修改：teleprompter.* / player.*
e2e/teleprompter.spec.ts                   # 生成测试媒体 + 全链路断言
```

---

### Task 1: 二进制获取脚本与 BinService

**Files:**
- Create: `scripts/fetch-bins.mjs`、`src/main/services/bins.ts`、`test/bins.test.ts`
- Modify: `resources/bin/README.md`、`.gitignore`（加 `resources/bin/*.exe`）

**Interfaces:**
- Produces: `resolveBinsDir(isPackaged: boolean, appPath: string, resourcesPath: string): string`；`checkBins(dir: string): Promise<{ ffmpeg: BinCheck; ffprobe: BinCheck }>`，`BinCheck = { present: boolean; version: string | null; path: string }`（spawn `-version` 取首行，5s 超时；缺失时 present=false 不抛错）。

- [ ] **Step 1: 写失败测试**

`test/bins.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { checkBins, resolveBinsDir } from '../src/main/services/bins'

describe('resolveBinsDir', () => {
  it('dev 取 appPath/resources/bin，packaged 取 resourcesPath/bin', () => {
    expect(resolveBinsDir(false, 'C:/app', 'C:/res')).toBe(join('C:/app', 'resources', 'bin'))
    expect(resolveBinsDir(true, 'C:/app', 'C:/res')).toBe(join('C:/res', 'bin'))
  })
})

describe('checkBins', () => {
  it('目录为空时返回 present:false 且不抛错', async () => {
    const r = await checkBins(join(process.cwd(), 'resources', 'bin', '__nonexistent__'))
    expect(r.ffmpeg.present).toBe(false)
    expect(r.ffprobe.present).toBe(false)
  })
  it('真实二进制存在时探测到版本（若已运行 fetch-bins）', async () => {
    const dir = join(process.cwd(), 'resources', 'bin')
    if (!existsSync(join(dir, 'ffmpeg.exe'))) return // 脚本未运行时跳过
    const r = await checkBins(dir)
    expect(r.ffmpeg.present).toBe(true)
    expect(r.ffmpeg.version).toMatch(/ffmpeg version/i)
  })
})
```

- [ ] **Step 2: 运行确认失败** — `npx vitest run test/bins.test.ts`（模块不存在）。

- [ ] **Step 3: 实现**

`scripts/fetch-bins.mjs`：
```js
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dest = join(root, 'resources', 'bin')
const zip = join(tmpdir(), 'ffmpeg-win64.zip')
const URL = 'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip'

if (existsSync(join(dest, 'ffmpeg.exe')) && existsSync(join(dest, 'ffprobe.exe'))) {
  console.log('bins already present, skip')
  process.exit(0)
}
mkdirSync(dest, { recursive: true })
console.log('downloading', URL)
execFileSync('curl', ['-fL', '-o', zip, URL], { stdio: 'inherit' })
const work = mkdtempSync(join(tmpdir(), 'ffmpeg-x-'))
execFileSync('tar', ['-xf', zip, '-C', work], { stdio: 'inherit' })
const inner = join(work, 'ffmpeg-master-latest-win64-gpl', 'bin')
copyFileSync(join(inner, 'ffmpeg.exe'), join(dest, 'ffmpeg.exe'))
copyFileSync(join(inner, 'ffprobe.exe'), join(dest, 'ffprobe.exe'))
rmSync(work, { recursive: true, force: true })
rmSync(zip, { force: true })
console.log('bins installed to', dest)
```

`src/main/services/bins.ts`：
```ts
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface BinCheck { present: boolean; version: string | null; path: string }

export function resolveBinsDir(isPackaged: boolean, appPath: string, resourcesPath: string): string {
  return isPackaged ? join(resourcesPath, 'bin') : join(appPath, 'resources', 'bin')
}

function probe(exe: string): Promise<BinCheck> {
  return new Promise((resolve) => {
    if (!existsSync(exe)) return resolve({ present: false, version: null, path: exe })
    execFile(exe, ['-version'], { timeout: 5000 }, (err, stdout) => {
      const version = err ? null : (stdout.split(/\r?\n/)[0] ?? null)
      resolve({ present: !err, version, path: exe })
    })
  })
}

export async function checkBins(dir: string): Promise<{ ffmpeg: BinCheck; ffprobe: BinCheck }> {
  const [ffmpeg, ffprobe] = await Promise.all([
    probe(join(dir, 'ffmpeg.exe')),
    probe(join(dir, 'ffprobe.exe'))
  ])
  return { ffmpeg, ffprobe }
}
```

`.gitignore` 追加：`resources/bin/*.exe`；README 写明来源 BtbN release 与重新获取命令。

- [ ] **Step 4: 获取二进制并验证**

Run: `node scripts/fetch-bins.mjs && npx vitest run test/bins.test.ts`
Expected: 下载成功；2+ 用例通过（第三个用例真实探测版本）。

- [ ] **Step 5: Commit** — `feat: add ffmpeg bin fetch script and bin service`

---

### Task 2: 共享媒体类型与引擎选择启发式（TDD）

**Files:**
- Create: `src/shared/media.ts`、`src/shared/engine-select.ts`、`test/engine-select.test.ts`

**Interfaces:**
- Produces:
  - `interface MediaInfo { path: string; durationMs: number; hasAudio: boolean; hasVideo: boolean; audioCodec: string | null; container: string; sampleRate: number | null; bitDepth: number | null; engineHint: 'media' | 'pcm' }`
  - `interface PeaksResult { peaks: number[]; durationMs: number }`（peaks 为 0..1 RMS，默认 1200 桶）
  - `recommendEngine(container: string, audioCodec: string | null, canPlayType: (type: string) => string): 'media' | 'pcm'` — 规则：容器/编码在 allowlist 且 canPlayType 非空 → 'media'；否则 'pcm'。allowlist 常量 `MEDIA_ENGINE_ALLOWLIST`：容器 `mp3|wav|flac|ogg|opus|m4a|mp4|webm|mov|aac`，编码 `mp3|aac|flac|opus|vorbis|pcm_s16le|pcm_s24le|alac`（alac 仍以 canPlayType('audio/mp4; codecs="alac"') 实测为准）。

- [ ] **Step 1: 失败测试**

`test/engine-select.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { recommendEngine } from '../src/shared/engine-select'

const yes = () => 'probably'
const no = () => ''

describe('recommendEngine', () => {
  it('allowlist 内且 canPlayType 支持 → media', () => {
    expect(recommendEngine('mp3', 'mp3', yes)).toBe('media')
    expect(recommendEngine('flac', 'flac', yes)).toBe('media')
  })
  it('异域容器 → pcm', () => {
    expect(recommendEngine('ape', null, yes)).toBe('pcm')
    expect(recommendEngine('dsf', null, yes)).toBe('pcm')
    expect(recommendEngine('wma', null, yes)).toBe('pcm')
  })
  it('allowlist 内但 canPlayType 拒绝 → pcm', () => {
    expect(recommendEngine('m4a', 'alac', no)).toBe('pcm')
  })
  it('未知编码 → 保守走 pcm', () => {
    expect(recommendEngine('mp4', 'h265', yes)).toBe('pcm')
  })
})
```

- [ ] **Step 2: RED** — `npx vitest run test/engine-select.test.ts`。

- [ ] **Step 3: 实现**

`src/shared/media.ts` 按上述接口定义。`src/shared/engine-select.ts`：
```ts
const CONTAINER_ALLOWLIST = new Set(['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'mp4', 'webm', 'mov', 'aac'])
const CODEC_ALLOWLIST = new Set(['mp3', 'aac', 'flac', 'opus', 'vorbis', 'pcm_s16le', 'pcm_s24le', 'alac'])

export function recommendEngine(
  container: string,
  audioCodec: string | null,
  canPlayType: (type: string) => string
): 'media' | 'pcm' {
  const c = container.toLowerCase().split('.').pop() ?? container.toLowerCase()
  if (!CONTAINER_ALLOWLIST.has(c)) return 'pcm'
  const mimeMap: Record<string, string> = {
    mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg',
    opus: 'audio/ogg; codecs=opus', m4a: 'audio/mp4', mp4: 'audio/mp4',
    webm: 'audio/webm', mov: 'audio/mp4', aac: 'audio/aac'
  }
  const mime = mimeMap[c] ?? 'audio/mpeg'
  const probeType = audioCodec === 'alac' ? 'audio/mp4; codecs="alac"' : mime
  const codecKnown = !audioCodec || CODEC_ALLOWLIST.has(audioCodec)
  return codecKnown && canPlayType(probeType) !== '' ? 'media' : 'pcm'
}
```

- [ ] **Step 4: GREEN + typecheck**。

- [ ] **Step 5: Commit** — `feat: add shared media types and engine selection heuristic`

---

### Task 3: 转写模型与 SRT/VTT/JSON 解析、写出、词级内插（TDD 全量）

**Files:**
- Create: `src/shared/transcript.ts`、`src/shared/transcript/parse-srt.ts`、`parse-vtt.ts`、`parse-json.ts`、`writer.ts`、`interpolate.ts`、`test/transcript-parse.test.ts`、`test/transcript-writer.test.ts`

**Interfaces:**
- Produces:
  - `interface TranscriptWord { text: string; start: number; end: number; conf?: number }`
  - `interface TranscriptSegment { text: string; start: number; end: number; words: TranscriptWord[] }`
  - `interface TranscriptDoc { version: 1; language?: string; segments: TranscriptSegment[] }`
  - `parseSrt(input: string): TranscriptDoc`；`parseVtt(input: string): TranscriptDoc`（容忍 WEBVTT 头、MM:SS.mmm 与 HH:MM:SS.mmm、cue 内多行、跳过 NOTE/STYLE）
  - `parseJson(input: string): TranscriptDoc`（校验 version===1 与 segments 结构，非法抛 `Error('invalid transcript json')`）
  - `toSrt(doc): string`、`toVtt(doc): string`、`toJson(doc): string`（每 cue 行文本 = segment.text；时间 `HH:MM:SS,mmm`(SRT) / `HH:MM:SS.mmm`(VTT)）
  - `interpolateWords(doc): TranscriptDoc` — 对 words 为空的 segment，按字符数比例在 [start,end] 内生成伪词（空白切分；中文按字切分），保证 `words[0].start===segment.start`、末词 end===segment.end
  - `flattenWords(doc): TranscriptWord[]`（时间序）；`findWordIndex(words, t): number`（二分，t<首词 start 返回 0，t>末词 end 返回 length-1）

- [ ] **Step 1: 失败测试（解析/写出往返 + 内插 + 二分）**

`test/transcript-parse.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { parseSrt, parseVtt } from '../src/shared/transcript/parse-srt'
import { parseJson } from '../src/shared/transcript/parse-json'
import { interpolateWords } from '../src/shared/transcript/interpolate'
import { flattenWords, findWordIndex } from '../src/shared/transcript'

const SRT = `1
00:00:01,000 --> 00:00:03,500
Hello world
second line

2
00:00:04,000 --> 00:00:06,000
How are you
`

describe('parseSrt', () => {
  it('解析 cue 时间与多行文本', () => {
    const doc = parseSrt(SRT)
    expect(doc.segments).toHaveLength(2)
    expect(doc.segments[0]).toMatchObject({ start: 1, end: 3.5, text: 'Hello world\nsecond line', words: [] })
    expect(doc.segments[1]!.start).toBe(4)
  })
})

describe('parseVtt', () => {
  it('容忍 WEBVTT 头与 MM:SS.mmm', () => {
    const doc = parseVtt(`WEBVTT\n\n00:01.000 --> 00:02.500\nHi there\n`)
    expect(doc.segments[0]).toMatchObject({ start: 1, end: 2.5, text: 'Hi there' })
  })
})

describe('parseJson', () => {
  it('接受合法文档并拒绝非法结构', () => {
    const ok = parseJson(JSON.stringify({ version: 1, segments: [{ text: 'a', start: 0, end: 1, words: [] }] }))
    expect(ok.version).toBe(1)
    expect(() => parseJson('{"version":2,"segments":[]}')).toThrow('invalid transcript json')
  })
})

describe('interpolateWords', () => {
  it('按字符比例生成词并把边界对齐 segment', () => {
    const doc = interpolateWords(parseSrt(SRT))
    const seg = doc.segments[0]!
    expect(seg.words.map((w) => w.text).join(' ')).toContain('Hello')
    expect(seg.words[0]!.start).toBe(1)
    expect(seg.words.at(-1)!.end).toBe(3.5)
    for (let i = 1; i < seg.words.length; i++) {
      expect(seg.words[i]!.start).toBeGreaterThanOrEqual(seg.words[i - 1]!.end - 1e-9)
    }
  })
})

describe('findWordIndex', () => {
  it('二分命中与边界钳制', () => {
    const doc = interpolateWords(parseSrt(SRT))
    const words = flattenWords(doc)
    expect(findWordIndex(words, -5)).toBe(0)
    expect(findWordIndex(words, 999)).toBe(words.length - 1)
    const mid = words[1]!
    expect(findWordIndex(words, (mid.start + mid.end) / 2)).toBe(1)
  })
})
```

`test/transcript-writer.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { parseSrt } from '../src/shared/transcript/parse-srt'
import { toSrt, toVtt, toJson } from '../src/shared/transcript/writer'

const doc = parseSrt(`1\n00:00:01,000 --> 00:00:03,500\nHello\n`)
describe('writer', () => {
  it('SRT 往返保持时间与文本', () => {
    const back = parseSrt(toSrt(doc))
    expect(back.segments[0]!.start).toBe(1)
    expect(back.segments[0]!.end).toBe(3.5)
    expect(back.segments[0]!.text).toBe('Hello')
  })
  it('VTT 带 WEBVTT 头且小数点为点', () => {
    expect(toVtt(doc).startsWith('WEBVTT')).toBe(true)
    expect(toVtt(doc)).toContain('00:00:01.000 --> 00:00:03.500')
  })
  it('JSON 为合法 version 1 文档', () => {
    expect(JSON.parse(toJson(doc)).version).toBe(1)
  })
})
```

- [ ] **Step 2: RED** — 两个测试文件均失败（模块缺失）。

- [ ] **Step 3: 实现（要点）**

- SRT/VTT 共用一个 cue 解析器：`parseTimestamp(s)` 支持 `HH:MM:SS,mmm`/`HH:MM:SS.mmm`/`MM:SS.mmm`；VTT 先剔除 `WEBVTT` 头与 `NOTE|STYLE|REGION` 块；SRT 忽略纯数字序号行。
- `interpolateWords`：中文（含 CJK 字符）逐字成词、拉丁按空白分词；时长按每词字符数占比分配，浮点误差把尾差补到最后词；结果时间单调不减（相邻词 start = 前词 end，避免缝隙）。
- `findWordIndex`：标准 lower-bound 二分。
- `parseJson` 校验 `version===1`、segments 数组、每段数值有限，否则 throw 固定消息。

- [ ] **Step 4: GREEN + typecheck**。

- [ ] **Step 5: Commit** — `feat: add transcript model, srt/vtt/json parsers and writers`

---

### Task 4: MediaService（主进程：probe / peaks / decodePcm）+ IPC 扩展

**Files:**
- Create: `src/main/services/media.ts`、`test/media-service.test.ts`
- Modify: `src/shared/ipc.ts`（通道 `media:probe` `media:peaks` `media:decodePcm` `practice:report` `app:openFile` + `AuroraApi` 扩展）、`src/main/ipc.ts`（`bindMedia`）、`src/preload/index.ts` / `index.d.ts`、`src/main/index.ts`（构造 MediaService 并注册；`AURORA_OPEN_FILE` 广播）

**Interfaces:**
- Produces:
  - `createMediaService(binsDir: string)`：`probe(path): Promise<MediaInfo>`（ffprobe `-v error -print_format json -show_format -show_streams`；解析 duration（`format.duration` 秒→ms）、容器（`format.format_name` 首项）、音频流 codec/sample_rate/bits_per_raw_sample；`engineHint` 由 `recommendEngine(container, codec, () => 'probably')` 初判，渲染层再用真实 canPlayType 复核）
  - `peaks(path, buckets=1200): Promise<PeaksResult>`（ffmpeg `-i path -vn -ac 1 -ar 8000 -f f32le -` 流式，按桶计算 RMS 归一化）
  - `decodePcm(path, targetSampleRate): Promise<{ sampleRate: number; channels: number; data: ArrayBuffer }>`（ffmpeg `-vn -ac 2 -ar <target> -f f32le -`，`aresample=resampler=soxr:precision=28` 仅在 targetRate < 源率时应用；结果 >600MB 时 throw `Error('media too long for pcm engine')`）
  - IPC：`window.aurora.media.probe/peaks/decodePcm`；ArrayBuffer 经 structured clone 直传。
- Consumes: Task 1 `resolveBinsDir/checkBins`、Task 2 类型与 `recommendEngine`。

- [ ] **Step 1: 失败测试（用真实二进制 + 现场生成 fixture）**

`test/media-service.test.ts`：
```ts
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMediaService } from '../src/main/services/media'

const bins = join(process.cwd(), 'resources', 'bin')
const hasBins = existsSync(join(bins, 'ffmpeg.exe'))
const tmp = join(process.cwd(), 'test', '.tmp-media')
const wav = join(tmp, 'sine.wav')

describe.skipIf(!hasBins)('MediaService (real ffmpeg)', () => {
  beforeAll(() => {
    mkdirSync(tmp, { recursive: true })
    execFileSync(join(bins, 'ffmpeg.exe'), ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', wav], { stdio: 'ignore' })
  })
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))

  it('probe 返回时长/音频流/引擎初判', async () => {
    const svc = createMediaService(bins)
    const info = await svc.probe(wav)
    expect(info.durationMs).toBeGreaterThan(1800)
    expect(info.durationMs).toBeLessThan(2300)
    expect(info.hasAudio).toBe(true)
    expect(info.sampleRate).toBe(44100)
    expect(['media', 'pcm']).toContain(info.engineHint)
  })
  it('peaks 有指定桶数且值域 0..1', async () => {
    const svc = createMediaService(bins)
    const { peaks } = await svc.peaks(wav, 64)
    expect(peaks).toHaveLength(64)
    for (const p of peaks) { expect(p).toBeGreaterThanOrEqual(0); expect(p).toBeLessThanOrEqual(1) }
    expect(Math.max(...peaks)).toBeGreaterThan(0.1)
  })
  it('decodePcm 输出 2 声道 f32 且长度符合时长', async () => {
    const svc = createMediaService(bins)
    const out = await svc.decodePcm(wav, 48000)
    expect(out.sampleRate).toBe(48000)
    expect(out.channels).toBe(2)
    const frames = out.data.byteLength / 4 / 2
    expect(frames / 48000).toBeGreaterThan(1.8)
  })
})
```

- [ ] **Step 2: RED**（模块缺失）。

- [ ] **Step 3: 实现**

- `probe`：ffprobe JSON 解析；`duration = parseFloat(format.duration)`；无时长（如部分流）throw `Error('cannot read duration')`。
- `peaks`：spawn ffmpeg，stdout 收集 Float32 buffer；分桶求 RMS：`rms = sqrt(sum(x²)/n)`；全局 max 归一化（max===0 时全 0）。
- `decodePcm`：同 spawn 收集；先 `probe` 拿源 sampleRate/channels；目标率取入参 clamp 到 `[8000, 384000]`；命令参数数组（禁 shell 字符串）。
- IPC bindMedia：3 个 handle 直通；参数校验：path 必须 string 且 `existsSync`，否则 throw `Error('invalid path')`。
- main/index.ts：`const media = createMediaService(binsDir)`；`bindMedia(ipcMain, media)`；`if (process.env['AURORA_OPEN_FILE'] && existsSync(...)) win.webContents.once('did-finish-load', () => win.webContents.send('app:openFile', process.env['AURORA_OPEN_FILE']))`。
- preload：`media.{probe,peaks,decodePcm}`、`app.onOpenFile(cb)`（`ipcRenderer.on` 包一层返回退订函数）。

- [ ] **Step 4: GREEN + typecheck**。

- [ ] **Step 5: Commit** — `feat: add media service with probe, peaks and pcm decode over ipc`

---

### Task 5: PlaybackClock 抽象 + E1 MediaElement 引擎

**Files:**
- Create: `src/renderer/src/lib/playback/types.ts`、`src/renderer/src/lib/playback/media-engine.ts`、`test/media-engine.test.ts`

**Interfaces:**
- Produces:
  - `interface PlaybackState { playing: boolean; ended: boolean }`
  - `interface PlaybackClock { readonly engine: 'media' | 'pcm'; readonly ratePitchNote: string | null; load(src: MediaSource): Promise<void>; play(): Promise<void>; pause(): void; seek(sec: number): void; setRate(rate: number): void; getPosition(): number; getDuration(): number; subscribe(cb: (state: PlaybackState) => void): () => void; dispose(): void }`
  - `interface MediaSource { path: string; url: string; info: MediaInfo }`（url 为 `file://` URL，由调用方转换）
  - `createMediaEngine(): PlaybackClock`（E1：`HTMLAudioElement`（无视频）或 `HTMLVideoElement`（hasVideo），`preservesPitch=true`，rate clamp [0.5,2]）
- 行为：`load` 设置 src 并等待 `loadedmetadata`（10s 超时 throw）；`seek` 直接赋值 currentTime；`subscribe` 在 play/pause/ended/timeupdate(250ms) 时回调；`dispose` 移除 src + 卸载监听。

- [ ] **Step 1: 失败测试（jsdom + 假媒体元素）**

`test/media-engine.test.ts`：
```ts
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMediaEngine } from '../src/renderer/src/lib/playback/media-engine'
import type { MediaInfo } from '../src/shared/media'

const info: MediaInfo = {
  path: 'C:/x/a.mp3', durationMs: 20000, hasAudio: true, hasVideo: false,
  audioCodec: 'mp3', container: 'mp3', sampleRate: 44100, bitDepth: null, engineHint: 'media'
}

function fakeMedia(): HTMLMediaElement {
  const el = document.createElement('audio')
  Object.defineProperty(el, 'duration', { configurable: true, value: 20 })
  Object.defineProperty(el, 'preservesPitch', { configurable: true, writable: true, value: false })
  el.play = vi.fn(async () => {
    Object.defineProperty(el, 'paused', { configurable: true, value: false })
    el.dispatchEvent(new Event('play'))
  })
  el.pause = vi.fn(() => {
    Object.defineProperty(el, 'paused', { configurable: true, value: true })
    el.dispatchEvent(new Event('pause'))
  })
  el.load = vi.fn(() => queueMicrotask(() => el.dispatchEvent(new Event('loadedmetadata'))))
  return el
}

describe('createMediaEngine (E1)', () => {
  let el: HTMLMediaElement
  beforeEach(() => { el = fakeMedia() })

  it('load → 播放 → 位置随 currentTime → 暂停回调', async () => {
    const engine = createMediaEngine({ createElement: () => el })
    const states: boolean[] = []
    engine.subscribe((s) => states.push(s.playing))
    await engine.load({ path: info.path, url: 'file:///x/a.mp3', info })
    expect(el.preservesPitch).toBe(true)
    await engine.play()
    expect(el.play).toHaveBeenCalled()
    ;(el as unknown as { currentTime: number }).currentTime = 3.2
    expect(engine.getPosition()).toBeCloseTo(3.2)
    engine.pause()
    expect(states.at(-1)).toBe(false)
  })

  it('setRate 钳制在 0.5..2', async () => {
    const engine = createMediaEngine({ createElement: () => el })
    await engine.load({ path: info.path, url: 'file:///x/a.mp3', info })
    engine.setRate(9)
    expect(el.playbackRate).toBe(2)
    engine.setRate(0.01)
    expect(el.playbackRate).toBe(0.5)
  })

  it('getDuration 优先用 info.durationMs', async () => {
    const engine = createMediaEngine({ createElement: () => el })
    await engine.load({ path: info.path, url: 'file:///x/a.mp3', info })
    expect(engine.getDuration()).toBe(20)
  })
})
```

- [ ] **Step 2: RED**。

- [ ] **Step 3: 实现**

要点：工厂可注入 `createElement`（默认按 `hasVideo` 建 audio/video，`preload='auto'`）；`timeupdate` 节流到 ≥250ms 回调；`ratePitchNote` 返回 `null`（E1 不变调，无需提示）；`load` 里 `el.src = url; el.load()`，超时用 `setTimeout` 清监听后 reject。

- [ ] **Step 4: GREEN + typecheck**。

- [ ] **Step 5: Commit** — `feat: add playback clock abstraction and media element engine`

---

### Task 6: E2 PCM 引擎（AudioContext 调度）

**Files:**
- Create: `src/renderer/src/lib/playback/pcm-engine.ts`、`src/renderer/src/lib/playback/create-clock.ts`、`test/pcm-engine.test.ts`、`test/create-clock.test.ts`

**Interfaces:**
- Produces:
  - `createPcmEngine(deps: { audioContext?: AudioContext; decode: (path: string, targetRate: number) => Promise<{ sampleRate: number; channels: number; data: ArrayBuffer }> }): PlaybackClock`
  - 行为：`load` 调 decode（目标率 = `ctx.sampleRate`）→ 构造 `AudioBuffer`（setChannelData 拆 2 声道）；`play` 从当前逻辑位置 `ctx.currentTime` 基准建 `AudioBufferSourceNode(start at offset, playbackRate=rate)`；`getPosition` = `offset + (ctx.currentTime - ctxStart) * rate`（暂停时返回冻结值，clamp 到 duration）；`seek` 暂停重排；`ended` = position ≥ duration；`ratePitchNote = '倍速会改变音高（该格式使用 PCM 引擎）'`（i18n key `player.pcmRateNote` 由 UI 层查表，引擎只暴露 `'pcm-varispeed'` 标记——接口字段改为 `ratePitchNote: 'pcm-varispeed' | null`）。
  - `createClock(deps: { info: MediaInfo; canPlayType: (t: string) => string; createMediaElement?: () => HTMLMediaElement; pcm: { audioContext?: AudioContext; decode: ... } }): PlaybackClock` — 用 `recommendEngine` 决策：'media' → createMediaEngine；'pcm' → createPcmEngine。

- [ ] **Step 1: 失败测试（假 AudioContext）**

`test/pcm-engine.test.ts`：
```ts
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createPcmEngine } from '../src/renderer/src/lib/playback/pcm-engine'
import type { MediaInfo } from '../src/shared/media'

const info: MediaInfo = {
  path: 'C:/x/a.ape', durationMs: 10000, hasAudio: true, hasVideo: false,
  audioCodec: null, container: 'ape', sampleRate: 44100, bitDepth: 16, engineHint: 'pcm'
}

function fakeCtx() {
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; buffer: unknown; playbackRate: { value: number }; onended: (() => void) | null }[] = []
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {}),
    suspend: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createBuffer: (ch: number, len: number, rate: number) => ({
      numberOfChannels: ch, length: len, sampleRate: rate, duration: len / rate,
      getChannelData: (i: number) => new Float32Array(len).fill(i === 0 ? 0.5 : 0.25),
      copyToChannel: vi.fn()
    }),
    createBufferSource: () => {
      const s = { start: vi.fn(), stop: vi.fn(), buffer: null as unknown, playbackRate: { value: 1 }, onended: null as (() => void) | null, connect: vi.fn(), disconnect: vi.fn() }
      sources.push(s)
      return s
    }
  }
  return { ctx: ctx as unknown as AudioContext, sources }
}

const decode = vi.fn(async () => ({ sampleRate: 48000, channels: 2, data: new ArrayBuffer(48000 * 2 * 4 * 10) }))

describe('createPcmEngine (E2)', () => {
  it('load 解码建 buffer，play 从 offset 起播，位置随时钟推进', async () => {
    const { ctx, sources } = fakeCtx()
    const engine = createPcmEngine({ audioContext: ctx, decode })
    await engine.load({ path: info.path, url: '', info })
    expect(decode).toHaveBeenCalledWith(info.path, 48000)
    await engine.play()
    expect(sources[0]!.start).toHaveBeenCalledWith(0, 0)
    ;(ctx as unknown as { currentTime: number }).currentTime = 2
    expect(engine.getPosition()).toBeCloseTo(2)
    engine.pause()
    const frozen = engine.getPosition()
    ;(ctx as unknown as { currentTime: number }).currentTime = 5
    expect(engine.getPosition()).toBeCloseTo(frozen)
  })
  it('setRate 重建 source 且位置连续', async () => {
    const { ctx, sources } = fakeCtx()
    const engine = createPcmEngine({ audioContext: ctx, decode })
    await engine.load({ path: info.path, url: '', info })
    await engine.play()
    ;(ctx as unknown as { currentTime: number }).currentTime = 1
    engine.setRate(1.5)
    expect(sources[0]!.stop).toHaveBeenCalled()
    expect(sources[1]!.playbackRate.value).toBe(1.5)
  })
  it('ratePitchNote 标记为 pcm-varispeed', async () => {
    const { ctx } = fakeCtx()
    const engine = createPcmEngine({ audioContext: ctx, decode })
    expect(engine.ratePitchNote).toBe('pcm-varispeed')
  })
})
```

`test/create-clock.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { createClock } from '../src/renderer/src/lib/playback/create-clock'
import type { MediaInfo } from '../src/shared/media'

const base = { path: 'p', url: 'u', durationMs: 1000, hasAudio: true, hasVideo: false, audioCodec: 'mp3', sampleRate: 44100, bitDepth: null } as const

describe('createClock', () => {
  it('媒体支持 → media 引擎', () => {
    const clock = createClock({
      info: { ...base, container: 'mp3', engineHint: 'media' } as MediaInfo,
      canPlayType: () => 'probably',
      pcm: { decode: async () => ({ sampleRate: 48000, channels: 2, data: new ArrayBuffer(8) }) }
    })
    expect(clock.engine).toBe('media')
  })
  it('异域容器 → pcm 引擎', () => {
    const clock = createClock({
      info: { ...base, container: 'ape', audioCodec: null, engineHint: 'pcm' } as MediaInfo,
      canPlayType: () => 'probably',
      pcm: { decode: async () => ({ sampleRate: 48000, channels: 2, data: new ArrayBuffer(8) }) }
    })
    expect(clock.engine).toBe('pcm')
  })
})
```

- [ ] **Step 2: RED**。

- [ ] **Step 3: 实现**

- `pcm-engine`：内部 `buffer/ctx/anchor(逻辑位置)/anchorCtxTime/rate/source` 状态机；`schedule(fromSec)` 建新 source（`buffer`、`playbackRate.value=rate`、`connect(destination)`、`start(0, fromSec)`、`onended` 检查是否 seek/rate 重建引起（用 generation 计数，防旧 onended 误报 ended））；`pause` 时 `stop()` + 冻结；位置恒定由 `anchor + (ctx.currentTime - anchorCtxTime) * rate` 推导并 clamp。
- `create-clock`：决策后惰性构造；`recommendEngine(info.container, info.audioCodec, canPlayType)`。

- [ ] **Step 4: GREEN + typecheck**。

- [ ] **Step 5: Commit** — `feat: add pcm varispeed engine and clock factory`

---

### Task 7: 波形条与播放控制组件

**Files:**
- Create: `src/renderer/src/components/player/waveform.tsx`、`src/renderer/src/components/player/transport.tsx`、`src/renderer/src/lib/playback/format.ts`、`test/format.test.ts`、`test/transport.test.tsx`

**Interfaces:**
- Produces:
  - `formatTime(sec: number): string`（`m:ss` / `h:mm:ss`）
  - `<Waveform peaks={number[]} duration={number} getPosition={() => number} onSeek={(sec) => void} />` — canvas 绘制（devicePixelRatio 适配）；内部 rAF 更新进度遮罩；点击/拖拽 seek；canvas 上画已完成/未播放双色（令牌取值 `getComputedStyle(document.documentElement)` 读 `--accent` 与 `--border-strong`）。
  - `<Transport playing duration getPosition onToggle onSeekBy onRate rate onVolume volume />` — 播放/暂停、±5s、时间显示 `formatTime(position)+' / '+formatTime(duration)`、倍速菜单（0.5/0.75/1/1.25/1.5/1.75/2）、音量滑条。
- Consumes: 无新依赖。

- [ ] **Step 1: 失败测试**

`test/format.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { formatTime } from '../src/renderer/src/lib/playback/format'

describe('formatTime', () => {
  it('格式化 m:ss 与 h:mm:ss', () => {
    expect(formatTime(0)).toBe('0:00')
    expect(formatTime(65)).toBe('1:05')
    expect(formatTime(3725)).toBe('1:02:05')
    expect(formatTime(Number.NaN)).toBe('0:00')
  })
})
```

`test/transport.test.tsx`：
```tsx
// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { Transport } from '../src/renderer/src/components/player/transport'

beforeAll(() => { initI18n('zh-CN') })

describe('Transport', () => {
  it('点击播放按钮触发 onToggle；±5s 触发 onSeekBy', async () => {
    const onToggle = vi.fn()
    const onSeekBy = vi.fn()
    render(
      <Transport playing={false} duration={120} getPosition={() => 10} onToggle={onToggle}
        onSeekBy={onSeekBy} onRate={vi.fn()} rate={1} onVolume={vi.fn()} volume={0.8} />
    )
    await userEvent.click(screen.getByTestId('tp-toggle'))
    expect(onToggle).toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('tp-back5'))
    expect(onSeekBy).toHaveBeenCalledWith(-5)
    await userEvent.click(screen.getByTestId('tp-fwd5'))
    expect(onSeekBy).toHaveBeenCalledWith(5)
    expect(screen.getByTestId('tp-time').textContent).toContain('0:10')
  })
})
```

- [ ] **Step 2: RED**。

- [ ] **Step 3: 实现**

- waveform：`useEffect` 尺寸监听（ResizeObserver）→ `requestAnimationFrame` 循环按 `getPosition()/duration` 画进度；静音波形为 `--border-strong` 0.5 透明度，已播放为 `--accent`；指针事件计算 `x/width*duration`。
- transport：布局一行 flex；倍速用原生 `<select>`（本计划不引入 Popover，保持简单）；图标用 Phosphor `Play/Pause/CaretDoubleLeft/CaretDoubleRight/SpeakerHigh`。
- i18n 新增键（`player.play, player.pause, player.back5, player.forward5, player.speed, player.volume`）zh/en 同步。

- [ ] **Step 4: GREEN + typecheck**。

- [ ] **Step 5: Commit** — `feat: add waveform and transport player components`

---

### Task 8: 播放器 store 与提词器页面壳（真实路由）

**Files:**
- Create: `src/renderer/src/state/player.ts`、`src/renderer/src/modules/teleprompter/page.tsx`（替换占位）
- Modify: `src/renderer/src/modules/registry.tsx`（teleprompter 的 Page 指向真实页面）、`src/renderer/src/ipc-env.d.ts`（如存在则扩展 window.aurora 类型引用——以 Plan 1 的 `src/preload/index.d.ts` 为准，无需新文件时跳过此 Modify）

**Interfaces:**
- Produces（zustand `usePlayerStore`）：
  - 状态：`media: MediaSource | null; info: MediaInfo | null; doc: TranscriptDoc | null; peaks: number[]; clock: PlaybackClock | null; playing: boolean; rate: number; volume: number; offsetMs: number; displayMode: 'karaoke' | 'line' | 'scroll'; fontSize: number; scrollSpeed: number; loading: boolean; error: string | null; engineNote: 'pcm-varispeed' | null`
  - 动作：`openFile(path: string): Promise<void>`（probe → peaks → createClock → load；engineNote 来自 clock；错误写 error）、`openTranscript(pathOrDoc)`（含格式嗅探：`.srt/.vtt/.json`，json 走 parseJson）、`toggle/seekBy/setRate/setVolume/setOffset/setDisplayMode/setFontSize/setScrollSpeed/attachTranscriptDoc(doc)/dispose()`
  - `openFile` 会通过 `window.aurora.app.onOpenFile` 的订阅在页面挂载时接入（`AURORA_OPEN_FILE` 通路）。
- Page 壳行为：空态（拖放/打开按钮 + 支持格式说明）；已加载态渲染 `<Waveform/> + <Transport/>` + 占位舞台；顶栏「导入字幕」按钮（文件对话框 `window.aurora.dialog.open` 新通道，filter srt/vtt/json）。

- [ ] **Step 1: 失败测试（store 单测，mock window.aurora）**

`test/player-store.test.ts`：
```ts
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('usePlayerStore.openFile', () => {
  beforeEach(() => {
    vi.resetModules()
    const info = { path: 'C:/x/a.mp3', durationMs: 2000, hasAudio: true, hasVideo: false, audioCodec: 'mp3', container: 'mp3', sampleRate: 44100, bitDepth: null, engineHint: 'media' }
    ;(globalThis as Record<string, unknown>)['window'] = {
      aurora: {
        media: {
          probe: vi.fn(async () => info),
          peaks: vi.fn(async () => ({ peaks: [0.1, 0.5, 1], durationMs: 2000 })),
          decodePcm: vi.fn()
        },
        app: { onOpenFile: vi.fn(() => () => {}) }
      },
      matchMedia: vi.fn(() => ({ matches: true, addEventListener: vi.fn() })),
      AudioContext: class { sampleRate = 48000; resume = async () => {}; createBuffer = () => ({}) as never; createBufferSource = () => ({}) as never; currentTime = 0; destination = {} as never; close = async () => {} }
    }
  })

  it('openFile 装载 info/peaks 并创建 clock', async () => {
    const { usePlayerStore } = await import('../src/renderer/src/state/player')
    await usePlayerStore.getState().openFile('C:/x/a.mp3')
    const s = usePlayerStore.getState()
    expect(s.info?.durationMs).toBe(2000)
    expect(s.peaks).toHaveLength(3)
    expect(s.clock).not.toBeNull()
    expect(s.error).toBeNull()
  })

  it('openFile 错误进入 error 状态', async () => {
    const { usePlayerStore } = await import('../src/renderer/src/state/player')
    ;(window.aurora.media.probe as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'))
    await usePlayerStore.getState().openFile('C:/x/bad.mp3')
    expect(usePlayerStore.getState().error).toContain('boom')
    expect(usePlayerStore.getState().loading).toBe(false)
  })
})
```

- [ ] **Step 2: RED**。

- [ ] **Step 3: 实现**

- store 内 `setRate` 同步 clock.setRate 并持久化无（会话级即可，Plan 4 再进 settings）。
- `createClock` 的 canPlayType 用真实 `document.createElement('audio').canPlayType`。
- Page：`useEffect` 订阅 onOpenFile；拖放 `onDrop` 取 `e.dataTransfer.files[0].path`（Electron 提供 path）；「打开媒体」按钮用新 IPC `dialog:open`（main 端 `dialog.showOpenDialog` filter 音频/视频全部后缀）。
- i18n：`teleprompter.openMedia, teleprompter.importTranscript, teleprompter.dropHint, teleprompter.supportedFormats, teleprompter.emptyTitle` zh/en。
- 新增 IPC 通道 `dialog:open`（payload `{ filters: 'media' | 'transcript' }` → `string[]`），preload `dialog.open(filters)`。

- [ ] **Step 4: GREEN + typecheck + `npm run dev` 手动冒烟**（打开 sine.wav 播放正常、异域文件走 E2 提示变调）。

- [ ] **Step 5: Commit** — `feat: add player store and teleprompter page shell`

---

### Task 9: 卡拉 OK 渲染（主舞台组件）

**Files:**
- Create: `src/renderer/src/components/teleprompter/stage.tsx`、`src/renderer/src/components/teleprompter/karaoke-text.tsx`、`src/renderer/src/lib/teleprompter/active.ts`、`test/active.test.ts`、`test/karaoke-text.test.tsx`

**Interfaces:**
- Produces:
  - `computeActive(doc: TranscriptDoc, offsetMs: number, t: number): { segIndex: number; wordIndex: number; wordProgress: number }` — t 先加 offsetMs/1000；wordIndex 为 `flattenWords` 上的全局索引；wordProgress = clamp((t - word.start)/(word.end - word.start), 0, 1)；无词时返回 -1/-1/0。
  - `<KaraokeText doc offsetMs getPosition fontSize mode />` — 按 segment 渲染段落 p、按 word 渲染 span（data-wi 全局词索引）；已完成词 `text-secondary`，当前词用 `background: linear-gradient(90deg, var(--accent) calc(var(--p)*100%), var(--text-faint) 0)` + `background-clip:text;color:transparent` 实现逐词填充（`--p` 由 rAF 写入当前 span 的 style）；未来词 `text-faint`。rAF 循环仅在 `playing` 时跑（由 stage 传入 subscribing clock）。
  - `<TeleprompterStage />` 从 `usePlayerStore` 取字段渲染：文档空态提示；`mode==='karaoke'` 渲染 KaraokeText（容器 max-w-3xl mx-auto）；样式用 fontSize 内联 `style={{ fontSize }}`。
- Consumes: Task 3（`flattenWords/findWordIndex`）、Task 8 store。

- [ ] **Step 1: 失败测试**

`test/active.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { computeActive } from '../src/renderer/src/lib/teleprompter/active'
import type { TranscriptDoc } from '../src/shared/transcript'

const doc: TranscriptDoc = {
  version: 1,
  segments: [
    { text: 'ab cd', start: 1, end: 3, words: [ { text: 'ab', start: 1, end: 2 }, { text: 'cd', start: 2, end: 3 } ] },
    { text: 'ef', start: 3, end: 4, words: [ { text: 'ef', start: 3, end: 4 } ] }
  ]
}

describe('computeActive', () => {
  it('偏移按毫秒叠加', () => {
    expect(computeActive(doc, 0, 1.5).wordIndex).toBe(0)
    expect(computeActive(doc, -1000, 2.5).wordIndex).toBe(0) // 2.5-1=1.5s → 词0
    expect(computeActive(doc, 1000, 1.5).wordIndex).toBe(1)  // 1.5+1=2.5s → 词1
  })
  it('词内进度与边界', () => {
    expect(computeActive(doc, 0, 1.5).wordProgress).toBeCloseTo(0.5)
    expect(computeActive(doc, 0, 0).wordIndex).toBe(0)
    expect(computeActive(doc, 0, 99).wordIndex).toBe(2)
    expect(computeActive(doc, 0, 3.2).segIndex).toBe(1)
  })
  it('无词文档返回哨兵值', () => {
    const empty: TranscriptDoc = { version: 1, segments: [{ text: 'x', start: 0, end: 1, words: [] }] }
    expect(computeActive(empty, 0, 0.5)).toEqual({ segIndex: 0, wordIndex: -1, wordProgress: 0 })
  })
})
```

`test/karaoke-text.test.tsx`：
```tsx
// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { KaraokeText } from '../src/renderer/src/components/teleprompter/karaoke-text'
import type { TranscriptDoc } from '../src/shared/transcript'

beforeAll(() => { initI18n('zh-CN') })
const doc: TranscriptDoc = {
  version: 1,
  segments: [{ text: 'ab cd', start: 0, end: 2, words: [ { text: 'ab', start: 0, end: 1 }, { text: 'cd', start: 1, end: 2 } ] }]
}

describe('KaraokeText', () => {
  it('按词渲染 span 且已完成/当前/未到状态可区分', () => {
    render(<KaraokeText doc={doc} offsetMs={0} getPosition={() => 1.2} fontSize={32} />)
    const spans = screen.getAllByTestId('karaoke-word')
    expect(spans).toHaveLength(2)
    expect(spans[0]!.className).toContain('text-secondary')
    expect(spans[1]!.className).toContain('karaoke-active')
  })
})
```

- [ ] **Step 2: RED**。

- [ ] **Step 3: 实现**

- active.ts：内部缓存 `flattenWords(doc)`（以 doc 引用为 memo key）；返回结构如上。
- karaoke-text：初始渲染时按 `getPosition()` 计算一次（非播放时也可见状态）；`useEffect` rAF 循环 `querySelector('[data-wi="'+wi+'"]')` 更新 `--p` 与类名（避免 React 每帧重渲染）；词间空格 span；完成态用静态类。
- active 词样式类 `karaoke-active` 在 global.css 追加：
```css
.karaoke-active { background-image: linear-gradient(90deg, var(--accent) calc(var(--p, 0) * 100%), var(--text-faint) 0); -webkit-background-clip: text; background-clip: text; color: transparent; }
```
- Stage：karaoke 模式实现完整；line/scroll 于 Task 10 接入（stage 先留 switch 占位返回 karaoke，Task 10 填充）。

- [ ] **Step 4: GREEN + typecheck**。

- [ ] **Step 5: Commit** — `feat: add karaoke word-highlight rendering and stage`

---

### Task 10: 逐行模式、滚动模式与显示控制栏

**Files:**
- Create: `src/renderer/src/components/teleprompter/line-mode.tsx`、`scroll-mode.tsx`、`display-bar.tsx`、`test/scroll-mode.test.tsx`
- Modify: `src/renderer/src/components/teleprompter/stage.tsx`（三模式切换）、`src/renderer/src/modules/teleprompter/page.tsx`（挂载 DisplayBar）

**Interfaces:**
- Produces:
  - `<LineMode doc offsetMs getPosition fontSize playing />` — 只渲染当前段及其前后各一段；当前段大字号居中（fontSize），前后段 `text-faint` 小字；段内仍按词做卡拉 OK 填充（复用 KaraokeText 的词逻辑，通过 props `onlySegments={[i-1,i,i+1]}` 简化：LineMode 自带渲染）。
  - `<ScrollMode doc offsetMs getPosition fontSize playing scrollSpeed onManualScroll />` — 全量段落渲染，`requestAnimationFrame` 中把当前词 span 平滑滚到容器 40% 高度（lerp 0.15）；`scrollSpeed`（0.5–2）乘 lerp 系数；滚轮/触摸输入后 3s 内暂停自动滚动（`manualUntil`，倒计时后恢复）。
  - `<DisplayBar />` — 模式切换（三按钮，testid `mode-karaoke|mode-line|mode-scroll`）、字号滑条（20–72）、滚动速度滑条（仅 scroll 模式显示）、专注模式开关（隐藏波形/控制栏，Esc 退出）。
- Consumes: store 字段（displayMode/fontSize/scrollSpeed/setters）。

- [ ] **Step 1: 失败测试（滚动行为用假容器）**

`test/scroll-mode.test.tsx`：
```tsx
// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { ScrollMode } from '../src/renderer/src/components/teleprompter/scroll-mode'
import type { TranscriptDoc } from '../src/shared/transcript'

beforeAll(() => { initI18n('zh-CN') })

const doc: TranscriptDoc = {
  version: 1,
  segments: [
    { text: 'aa bb', start: 0, end: 2, words: [ { text: 'aa', start: 0, end: 1 }, { text: 'bb', start: 1, end: 2 } ] },
    { text: 'cc', start: 2, end: 3, words: [ { text: 'cc', start: 2, end: 3 } ] }
  ]
}

describe('ScrollMode', () => {
  it('渲染全部词并暴露容器 testid', () => {
    render(<ScrollMode doc={doc} offsetMs={0} getPosition={() => 0.2} fontSize={24} playing={false} scrollSpeed={1} />)
    expect(screen.getAllByTestId('karaoke-word')).toHaveLength(3)
    expect(screen.getByTestId('scroll-container')).toBeInTheDocument()
  })
  it('滚轮输入触发手动接管标记', () => {
    const onManual = vi.fn()
    render(<ScrollMode doc={doc} offsetMs={0} getPosition={() => 0.2} fontSize={24} playing={false} scrollSpeed={1} onManualScroll={onManual} />)
    screen.getByTestId('scroll-container').dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }))
    expect(onManual).toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: RED**。

- [ ] **Step 3: 实现**

- 滚动目标计算：`el = container.querySelector('[data-wi="'+wi+'"]')`，`target = el.offsetTop - container.clientHeight * 0.4`；每帧 `scrollTop += (target - scrollTop) * 0.15 * scrollSpeed`；无词/暂停时不动。jsdom 中 offsetTop 均为 0，测试只断言渲染与事件，不测滚动数值。
- 专注模式：store 加 `focusMode: boolean` 与 setter；Page 依据 focusMode 隐藏 Waveform/Transport/DisplayBar，Esc 监听退出。
- i18n：`player.modeKaraoke/modeLine/modeScroll, player.fontSize, player.scrollSpeed, player.focusMode` zh/en。

- [ ] **Step 4: GREEN + typecheck + dev 冒烟（切换三模式、调字号、滚动速度）**。

- [ ] **Step 5: Commit** — `feat: add line and scroll teleprompter modes with display controls`

---

### Task 11: 偏移校准、逐词重计时与文本编辑

**Files:**
- Create: `src/renderer/src/components/teleprompter/calibration-bar.tsx`、`src/renderer/src/lib/teleprompter/edit.ts`、`test/edit.test.ts`、`test/calibration-bar.test.tsx`
- Modify: `stage.tsx`（词点击 → 弹出编辑 popover：改文字/重打时间/合并下一词/拆分——用简单 inline 面板而非 Radix Popover，控制复杂度）

**Interfaces:**
- Produces（纯函数，全部返回新 doc，不改原对象）：
  - `retimeWord(doc, wi, start, end): TranscriptDoc`（同段相邻词边界不重叠：start clamp 到前词 end，end clamp 到后词 start；跨段允许）
  - `setWordText(doc, wi, text): TranscriptDoc`（仅改 text）
  - `mergeWordWithNext(doc, wi): TranscriptDoc`（文本 `a b` 拼接为 `a b`→`ab`? 规则：`prev.text + ' ' + next.text` 去重空格；时间 prev.start→next.end；段文本同步重算 = words.text join ' '）
  - `splitWord(doc, wi, atRatio=0.5): TranscriptDoc`（按字符占比切文本与时间）
  - `shiftAllTimes(doc, deltaSec): TranscriptDoc`（全局平移，clamp≥0）
  - 段文本一致性：所有变更后 `segment.text = segment.words.map(w=>w.text).join(' ')`。
- `<CalibrationBar />`：全局偏移滑条 −2000ms..+2000ms（步进 10ms）+ 数值输入 + 「重置」；写 store `offsetMs`。
- stage：karaoke/scroll 词 span 点击（非播放时）→ 选中词 index → `WordEditor` inline 面板（文本 input、start/end number、合并、拆分、应用/取消）；应用调 edit 函数后 `attachTranscriptDoc(newDoc)`。

- [ ] **Step 1: 失败测试**

`test/edit.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { mergeWordWithNext, retimeWord, setWordText, shiftAllTimes, splitWord } from '../src/renderer/src/lib/teleprompter/edit'
import type { TranscriptDoc } from '../src/shared/transcript'

const make = (): TranscriptDoc => ({
  version: 1,
  segments: [{ text: 'ab cd ef', start: 0, end: 3, words: [
    { text: 'ab', start: 0, end: 1 }, { text: 'cd', start: 1, end: 2 }, { text: 'ef', start: 2, end: 3 }
  ] }]
})

describe('retimeWord', () => {
  it('钳制不越邻词', () => {
    const d = retimeWord(make(), 1, -5, 9)
    expect(d.segments[0]!.words[1]).toMatchObject({ start: 1, end: 2 })
  })
})

describe('setWordText', () => {
  it('改文本并同步段文本', () => {
    const d = setWordText(make(), 0, 'AB')
    expect(d.segments[0]!.words[0]!.text).toBe('AB')
    expect(d.segments[0]!.text).toBe('AB cd ef')
    expect(make().segments[0]!.words[0]!.text).toBe('ab') // 不改原对象
  })
})

describe('mergeWordWithNext', () => {
  it('合并文本与时间', () => {
    const d = mergeWordWithNext(make(), 0)
    const w = d.segments[0]!.words
    expect(w).toHaveLength(2)
    expect(w[0]).toMatchObject({ text: 'ab cd', start: 0, end: 2 })
  })
})

describe('splitWord', () => {
  it('按比例切时间，字符均分', () => {
    const d = splitWord(make(), 1, 0.5)
    const w = d.segments[0]!.words
    expect(w).toHaveLength(4)
    expect(w[1]!.end).toBeCloseTo(1.5)
    expect(w[2]!.start).toBeCloseTo(1.5)
  })
})

describe('shiftAllTimes', () => {
  it('全局平移且不出现负时间', () => {
    const d = shiftAllTimes(make(), 0.5)
    expect(d.segments[0]!.start).toBeCloseTo(0.5)
    const back = shiftAllTimes(make(), -99)
    expect(back.segments[0]!.start).toBe(0)
  })
})
```

`test/calibration-bar.test.tsx`：
```tsx
// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { CalibrationBar } from '../src/renderer/src/components/teleprompter/calibration-bar'

beforeAll(() => { initI18n('zh-CN') })

describe('CalibrationBar', () => {
  it('数字输入更新偏移并支持重置', async () => {
    const onChange = vi.fn()
    render(<CalibrationBar offsetMs={100} onChange={onChange} />)
    const input = screen.getByTestId('cal-input')
    await userEvent.clear(input)
    await userEvent.type(input, '250')
    expect(onChange).toHaveBeenLastCalledWith(250)
    await userEvent.click(screen.getByTestId('cal-reset'))
    expect(onChange).toHaveBeenLastCalledWith(0)
  })
})
```

- [ ] **Step 2: RED**。

- [ ] **Step 3: 实现**

要点：edit 函数全部 immutable（structuredClone 或显式复制）；`retimeWord` 的 clamp 区间 `[前词end ?? -inf, 后词start ?? +inf]`，且 `start ≤ end`；`splitWord` 文本按 `Array.from(text)` 码点切分避免代理对问题。CalibrationBar 受控（受 `offsetMs`，`onChange` 向外），store 接线在 page。

- [ ] **Step 4: GREEN + typecheck**。

- [ ] **Step 5: Commit** — `feat: add calibration, retiming and transcript edit tools`

---

### Task 12: 导入/导出面板、练习上报、e2e 与收尾

**Files:**
- Create: `src/main/services/practice.ts`、`src/renderer/src/components/teleprompter/import-export.tsx`、`src/renderer/src/lib/teleprompter/use-practice.ts`、`test/practice-service.test.ts`、`test/use-practice.test.ts`、`e2e/teleprompter.spec.ts`
- Modify: `src/main/ipc.ts`（`bindPractice`）、`src/main/index.ts`（practice 服务注册）、`page.tsx`（挂载 ImportExport；标题显示媒体文件名）

**Interfaces:**
- Produces:
  - 主进程 `createPracticeService(baseDir)`：`report(rec: { mediaPath, listenedMs, durationMs }): Promise<PracticeRecord>`，`PracticeRecord = { id, mediaPath, startedAt, listenedMs, durationMs, completed }`（completed = durationMs>0 且 listenedMs/durationMs ≥ 0.8）；存储 `records/practice.json`（数组，原子写；文件损坏回退空数组）。
  - IPC `practice:report`；preload `practice.report`。
  - 渲染层 `usePracticeTracker()`：监听 clock 播放态累计 listenedMs（play 时 `setInterval` 100ms 累加 rate 加权：`listenedMs += 100 * rate`）；暂停 5s 或切歌/卸载时若 `listenedMs ≥ 3000` 调 report；≥80% 时在 UI 弹一次 toast（本计划用轻量内联提示：store `practiceFlash` 字段，Page 显示后 3s 自清）。
  - `<ImportExport />`：导入按钮（dialog.open('transcript') → 读文件文本 → 按后缀 parse → attachTranscriptDoc）；导出下拉（SRT/VTT/JSON → dialog.save → 主进程写文件；新增 IPC `dialog:save` payload `{ defaultName, content }`）。导入后若文档无词级时间自动 `interpolateWords`。
  - 练习报告全部经 IPC，渲染层不直写文件。
- e2e（`e2e/teleprompter.spec.ts`）：临时 userData；主进程 ffmpeg 生成 3s 440Hz wav + 手写 2 段 JSON 转写（覆盖 0–3s）；`AURORA_OPEN_FILE=<wav>` 启动；断言：页面显示文件名、波形 canvas 存在、点播放 1.2s 后暂停 → 词 span `karaoke-active` 存在且进度 `--p` > 0；导出 SRT（dialog 桩：用 `AURORA_DIALOG_SAVE_PATH` env 覆盖 dialog.save——main 端在测试钩子下直接返回该路径）；断言导出文件内容含 `-->`；等待 80% 上报：播放到结束（duration*0.85 后 seek 跳过等待——直接 `seek(2.6)` 再播放 500ms）→ 断言临时 userData 的 `aurora/records/practice.json` 出现 completed:true 记录。`AURORA_OPEN_FILE` 与 `AURORA_DIALOG_SAVE_PATH` 均加 `!app.isPackaged` 守卫。

- [ ] **Step 1: 失败测试（practice 服务 + tracker 纯逻辑）**

`test/practice-service.test.ts`：
```ts
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPracticeService } from '../src/main/services/practice'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'aurora-practice-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('practice service', () => {
  it('≥80% 记为完成并持久化', async () => {
    const svc = createPracticeService(dir)
    const rec = await svc.report({ mediaPath: 'C:/a.mp3', listenedMs: 8500, durationMs: 10000 })
    expect(rec.completed).toBe(true)
    const all = JSON.parse(await readFile(join(dir, 'practice.json'), 'utf8'))
    expect(all).toHaveLength(1)
    expect(await svc.list()).toHaveLength(1)
  })
  it('<80% 不完成；损坏文件回退空数组', async () => {
    const svc = createPracticeService(dir)
    const rec = await svc.report({ mediaPath: 'C:/a.mp3', listenedMs: 5000, durationMs: 10000 })
    expect(rec.completed).toBe(false)
    const fs = await import('node:fs/promises')
    await fs.writeFile(join(dir, 'practice.json'), '{bad', 'utf8')
    expect(await svc.list()).toHaveLength(0)
  })
})
```

`test/use-practice.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { accumulate } from '../src/renderer/src/lib/teleprompter/use-practice'

describe('accumulate', () => {
  it('按倍速加权累加并封顶时长', () => {
    expect(accumulate(0, 100, 1.5, 10000)).toBe(150)
    expect(accumulate(9950, 100, 1, 10000)).toBe(10000)
  })
})
```

- [ ] **Step 2: RED**。

- [ ] **Step 3: 实现**

- practice 服务：list 读缓存（进程内）+ 文件原子写；report push 后整体重写。
- `accumulate(listened, tickMs, rate, durationMs)` 纯函数抽出便于测试。
- dialog:save IPC：生产走 `dialog.showSaveDialog`；`!app.isPackaged && process.env.AURORA_DIALOG_SAVE_PATH` 时短路返回该路径并 `writeFile`。
- ImportExport 面板样式：Card + 两按钮 + 下拉；导出时 `toSrt/interpolateWords` 组合。
- i18n：`teleprompter.exportSrt/exportVtt/exportJson/imported/practiceDone/practiceHint, player.speed` 等 zh/en 补齐。

- [ ] **Step 4: 全量回归**

Run: `npm run typecheck && npm test && npm run build && npm run test:e2e`
Expected: 全绿（单测预计 40+；e2e 2 个 spec 均通过：smoke + teleprompter）。

- [ ] **Step 5: Commit** — `feat: add import/export, practice tracking and teleprompter e2e`

---

## 自检（写计划时已完成）

- **Spec 覆盖**：§5.3 双引擎与 HIRES 路径（E2 f32+soxr、E1 preservesPitch）、§5.4 三模式/校准/重计时/文本编辑/导入导出/专注模式、§5.7 practice 记录、§5.9 spawn 参数数组；练习 ≥80% 口径与 spec 一致。
- **占位扫描**：无 TBD；每步含命令或完整代码/规则。
- **类型一致性**：`MediaInfo/PeaksResult`（T2）→ MediaService（T4）→ preload（T4）→ store/engines（T5-8）逐级同名；`TranscriptDoc`（T3）在 T3/T9/T10/T11/T12 复用；`PlaybackClock.ratePitchNote` 在 T6 定为 `'pcm-varispeed' | null` 并在 T8 store 透传（以 T6 为准，Task 5 接口行中 `string | null` 实现时按 T6 收敛）。
- **测试可离线**：仅 T4/T12 e2e 需真实 ffmpeg（T1 已获取）；jsdom 测试全部假时钟/AudioContext，无网络依赖。

## 与后续计划的衔接

- Plan 3（识别工作台）将复用 `TranscriptDoc` 与 `interpolateWords` 产出识别结果并「送入提词器」（`attachTranscriptDoc` + `openFile` 已就绪）。
- Plan 4 把 practice/recognition 聚合为 `DailyActivity`（practice.json 已是最终形态数据源）。
- Plan 5 打包时需将 `resources/bin` 映射到 extraResources 并补 `sandbox` 决策与 `second-instance` 聚焦。
