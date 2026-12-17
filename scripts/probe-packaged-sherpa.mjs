// Packaged sherpa runtime probe: launches the built win-unpacked app, stages
// sherpa models into the real profile models dir, then drives TTS + ASR through
// the packaged renderer via CDP. Evidence only; does not modify app code.
import { spawn, execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'

if (!process.env.APPDATA) {
  console.error('APPDATA not set (Windows-only probe)')
  process.exit(2)
}
const root = process.cwd()
const exe = join(root, 'release', 'win-unpacked', 'Aurora.exe')
const modelsSeed = join(root, 'resources', 'models')
const profileModels = join(process.env.APPDATA, 'aurora', 'aurora', 'models')
const PORT = 9444

for (const name of ['tts-zh', 'sensevoice']) {
  const src = join(modelsSeed, name)
  const dst = join(profileModels, name)
  if (existsSync(src) && !existsSync(dst)) {
    console.log('staging', name)
    mkdirSync(profileModels, { recursive: true })
    cpSync(src, dst, { recursive: true })
  }
}

try {
  await fetch(`http://127.0.0.1:${PORT}/json`)
  console.error(`port busy: ${PORT}`)
  process.exit(2)
} catch {}

const child = spawn(exe, [`--remote-debugging-port=${PORT}`], { stdio: 'ignore' })
let ws
try {
  let target = null
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(500)
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json`)
      const pages = await res.json()
      target = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl) ?? null
    } catch {}
  }
  if (!target) throw new Error('no CDP page after 30s')

  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) pending.get(msg.id)(msg)
  }
  const call = (method, params) =>
    new Promise((resolve) => {
      const id = ++seq
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression, timeoutMs = 180000) => {
    const r = await call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      timeout: timeoutMs
    })
    return r.result
  }

  await evaluate(`document.readyState === 'complete' && !!window.aurora`, 15000)
  console.log('renderer ready, window.aurora present')

  const tts = await evaluate(
    `window.aurora.tts.synthesize({ text: '你好 world, this is a packaged voice probe.', language: 'zh', titleHint: 'pkg-tts-probe' })`
  )
  const ttsVal = tts?.result?.value
  if (!ttsVal?.record?.sourcePath) {
    throw new Error('TTS probe failed: ' + JSON.stringify(tts).slice(0, 500))
  }
  console.log('TTS OK (R8: Electron uses SAPI directly):', JSON.stringify({ degraded: ttsVal.degraded ?? null, wav: ttsVal.record.sourcePath, durationMs: ttsVal.record.durationMs }))
  if (ttsVal.degraded) {
    throw new Error('TTS unexpectedly degraded (R8 expects direct SAPI, no sherpa attempt)')
  }

  const asr = await evaluate(
    `(async () => {
      const res = await window.aurora.recognition.start({
        path: ${JSON.stringify(ttsVal.record.sourcePath)},
        options: {
          engine: 'sensevoice', language: 'auto', backend: 'stt',
          diarize: false, timestamps: false, markUncertain: false,
          punctuation: true, normalizeText: true, outputs: ['json']
        }
      })
      const jobId = res.jobId
      return await new Promise((resolve) => {
        const off = window.aurora.recognition.onEvent((e) => {
          if (e.jobId !== jobId) return
          if (e.phase === 'done') { off(); resolve({ ok: true, words: e.record?.wordCount, engine: e.record?.engine }) }
          if (e.phase === 'error') { off(); resolve({ ok: false, error: e.error }) }
        })
      })
    })()`
  )
  const asrVal = asr?.result?.value
  if (!asrVal?.ok) throw new Error('ASR probe failed: ' + JSON.stringify(asrVal ?? asr).slice(0, 500))
  console.log('ASR OK:', JSON.stringify(asrVal))
  console.log('PACKAGED PROBE: PASS (tts sapi-direct per R8 + asr sensevoice via packaged worker)')
} catch (err) {
  console.error('PACKAGED SHERPA PROBE: FAIL —', err.message)
  process.exitCode = 1
} finally {
  try { ws?.close() } catch {}
  try {
    execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {}
}
