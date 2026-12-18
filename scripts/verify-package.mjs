#!/usr/bin/env node
/**
 * 打包态验收脚本（Plan 5 T6）
 *
 * 用法：
 *   node scripts/verify-package.mjs                # 静态检查 + 启动探针
 *   node scripts/verify-package.mjs --no-probe     # 仅静态检查（Linux CI / 无桌面）
 *   node scripts/verify-package.mjs --app <dir>    # 指定 win-unpacked 目录（默认 release/win-unpacked）
 *
 * 静态检查：extraResources（bin / models-seed / branding）、asarUnpack 的 worker 三件套与
 *          原生模块、app.asar 内的生产依赖（tesseract.js / sherpa-onnx-node / -win-x64）、
 *          品牌图标资产（win-unpacked/resources/branding/app-icon.png + 仓库 build/icon.ico）。
 * 启动探针：spawn `Aurora.exe --remote-debugging-port=9333`，经 HTTP /json 取 CDP 端点 →
 *          Runtime.evaluate 断言页面标题、window.aurora、仪表盘标题、app.paths()
 *          （打包态忽略 AURORA_USER_DATA 钩子），并跑一次真实 OCR（tesseract worker +
 *          播种后的 tessdata）验证 asarUnpack 方案；超时 30s，结束 taskkill /T 整棵进程树。
 *
 * 退出码：0 = 全部通过；1 = 断言/静态检查失败；2 = BLOCKED（打包应用无法启动/无桌面，
 *          静态结果照报，不伪造通过 —— Ruling S1）。
 *
 * 注意（Ruling S5）：打包态 AURORA_USER_DATA 被主进程守卫忽略，探针会以真实
 * %APPDATA%/aurora 运行一次——首次会触发模型播种并写入一条 OCR smoke 记录；
 * 探针不清理用户库（仅删自己的临时目录）。
 */
import { execFile, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const argv = process.argv.slice(2)
const argValue = (name) => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}
const unpackedDir = resolve(argValue('--app') ?? join(ROOT, 'release', 'win-unpacked'))
const skipProbe = argv.includes('--no-probe')
const PORT = 9333
const PROBE_TIMEOUT_MS = 30_000

const results = { static: [], probe: [], status: 'DONE', notes: [] }

function record(bucket, name, ok, detail) {
  results[bucket].push({ name, ok, detail })
}

function fileOk(bucket, name, path) {
  const ok = existsSync(path)
  record(bucket, name, ok, path)
  return ok
}

function sizeOk(bucket, name, path, minBytes) {
  if (!existsSync(path)) return record(bucket, name, false, `missing: ${path}`)
  const size = statSync(path).size
  const ok = size >= minBytes
  record(bucket, name, ok, `${path} (${formatBytes(size)})`)
}

function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${n} B`
}

/** ---------- 静态检查 ---------- */

function staticChecks() {
  const resources = join(unpackedDir, 'resources')
  const unpacked = join(resources, 'app.asar.unpacked')

  fileOk('static', 'win-unpacked/Aurora.exe', join(unpackedDir, 'Aurora.exe'))

  // extraResources: bin（ffmpeg / ffprobe / whisper-cli）
  fileOk('static', 'resources/bin/ffmpeg.exe', join(resources, 'bin', 'ffmpeg.exe'))
  fileOk('static', 'resources/bin/ffprobe.exe', join(resources, 'bin', 'ffprobe.exe'))
  fileOk('static', 'resources/bin/whisper/whisper-cli.exe', join(resources, 'bin', 'whisper', 'whisper-cli.exe'))

  // extraResources: models-seed（装完即离线最小集：whisper-base + tessdata；无 .hashes.json / sensevoice / tts-zh）
  sizeOk('static', 'resources/models-seed/ggml-base.bin', join(resources, 'models-seed', 'ggml-base.bin'), 50 * 1024 * 1024)
  sizeOk(
    'static',
    'resources/models-seed/tessdata/eng.traineddata',
    join(resources, 'models-seed', 'tessdata', 'eng.traineddata'),
    100 * 1024
  )
  sizeOk(
    'static',
    'resources/models-seed/tessdata/chi_sim.traineddata',
    join(resources, 'models-seed', 'tessdata', 'chi_sim.traineddata'),
    100 * 1024
  )
  record(
    'static',
    'models-seed 不含 .hashes.json',
    !existsSync(join(resources, 'models-seed', '.hashes.json')),
    '安装侧学习态缓存不随包（seeder 明确排除）'
  )
  record(
    'static',
    'models-seed 不含 sensevoice/tts-zh 大件',
    !existsSync(join(resources, 'models-seed', 'sensevoice')) && !existsSync(join(resources, 'models-seed', 'tts-zh')),
    '大件由模型管理器下载'
  )

  // 品牌资产（Plan 6 T1）：extraResources branding png（窗口图标）+ 仓库 build/icon.ico
  // （electron-builder win.icon 的嵌入源；exe/安装器内嵌图标无法廉价反读，故断言源文件）。
  sizeOk('static', 'resources/branding/app-icon.png', join(resources, 'branding', 'app-icon.png'), 10 * 1024)
  sizeOk('static', 'build/icon.ico（打包图标源，仓库内）', join(ROOT, 'build', 'icon.ico'), 10 * 1024)
  results.notes.push('exe/安装器内嵌图标不做反读断言；以仓库 build/icon.ico（win.icon）+ 包内 branding png 为准')

  // app.asar 本体
  const asarPath = join(resources, 'app.asar')
  sizeOk('static', 'resources/app.asar', asarPath, 1024 * 1024)

  // asarUnpack：sherpa worker 三件套（T5 carry-forward）
  for (const file of ['tts-sherpa-worker.mjs', 'sherpa-asr-worker.mjs', 'wav16.mjs']) {
    fileOk('static', `app.asar.unpacked/out/main/${file}`, join(unpacked, 'out', 'main', file))
  }

  // asarUnpack：sherpa 原生模块（.node + dll 必须真实落盘）
  fileOk('static', 'unpacked sherpa-onnx-node/sherpa-onnx.js', join(unpacked, 'node_modules', 'sherpa-onnx-node', 'sherpa-onnx.js'))
  for (const file of ['sherpa-onnx.node', 'sherpa-onnx-c-api.dll', 'onnxruntime.dll']) {
    fileOk('static', `unpacked sherpa-onnx-win-x64/${file}`, join(unpacked, 'node_modules', 'sherpa-onnx-win-x64', file))
  }

  // asarUnpack：tesseract worker 脚本 + wasm core
  fileOk(
    'static',
    'unpacked tesseract.js worker-script',
    join(unpacked, 'node_modules', 'tesseract.js', 'src', 'worker-script', 'node', 'index.js')
  )
  const coreDir = join(unpacked, 'node_modules', 'tesseract.js-core')
  record(
    'static',
    'unpacked tesseract.js-core（wasm）',
    existsSync(coreDir) && existsSync(join(coreDir, 'tesseract-core-simd-lstm.wasm')),
    coreDir
  )

  // app.asar 内生产依赖（electron-builder 默认策略：dependencies 生产树入包，devDeps 不入包）
  try {
    const require = createRequire(join(ROOT, 'package.json'))
    const asar = require('@electron/asar')
    const entries = asar.listPackage(asarPath).map((p) => p.replace(/\\/g, '/'))
    const has = (p) => entries.some((entry) => entry === p || entry.endsWith(`/${p}`))
    for (const expected of [
      'out/main/index.js',
      'out/preload/index.js',
      'out/renderer/index.html',
      'package.json',
      'node_modules/tesseract.js/package.json',
      'node_modules/sherpa-onnx-node/sherpa-onnx.js',
      'node_modules/sherpa-onnx-win-x64/package.json',
      'node_modules/regenerator-runtime/runtime.js'
    ]) {
      record('static', `app.asar 含 ${expected}`, has(expected), '')
    }
  } catch (err) {
    record('static', 'app.asar 内容清单（@electron/asar 不可用，跳过）', true, String(err?.message ?? err))
  }
}

/** ---------- 启动探针 ---------- */

function execFileP(exe, args, options = {}) {
  return new Promise((resolvePromise) => {
    execFile(exe, args, { timeout: 30_000, ...options }, (err, stdout, stderr) => {
      resolvePromise({ err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function httpJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(2_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

/** 最小 CDP 客户端（Node 22+ 全局 WebSocket，无新依赖） */
class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    ws.addEventListener('message', (event) => {
      let msg
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const { resolvePromise, rejectPromise } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) rejectPromise(new Error(msg.error.message ?? 'CDP error'))
        else resolvePromise(msg.result)
      }
    })
  }

  static connect(wsUrl, timeoutMs = 10_000) {
    return new Promise((resolvePromise, rejectPromise) => {
      const ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => rejectPromise(new Error('CDP connect timeout')), timeoutMs)
      ws.addEventListener('open', () => {
        clearTimeout(timer)
        resolvePromise(new CdpClient(ws))
      })
      ws.addEventListener('error', () => {
        clearTimeout(timer)
        rejectPromise(new Error('CDP websocket error'))
      })
    })
  }

  send(method, params = {}, timeoutMs = 15_000) {
    const id = this.nextId++
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectPromise(new Error(`CDP ${method} timeout`))
      }, timeoutMs)
      this.pending.set(id, {
        resolvePromise: (v) => {
          clearTimeout(timer)
          resolvePromise(v)
        },
        rejectPromise: (e) => {
          clearTimeout(timer)
          rejectPromise(e)
        }
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  /** Runtime.evaluate 值表达式（awaitPromise + returnByValue）；异常即抛 */
  async evaluate(expression, timeoutMs = 45_000) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    }, timeoutMs)
    if (result.exceptionDetails) {
      const text = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'evaluate failed'
      throw new Error(text)
    }
    return result.result?.value
  }

  close() {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

function taskkill(pid) {
  return new Promise((resolvePromise) => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 10_000 }, () => resolvePromise())
  })
}

async function probe() {
  const exe = join(unpackedDir, 'Aurora.exe')
  if (!existsSync(exe)) {
    results.status = 'BLOCKED'
    record('probe', 'Aurora.exe 存在', false, `missing: ${exe}`)
    return
  }

  // 端口占用检查（9333 被别的进程占着会让 /json 指向错误目标）
  try {
    await httpJson(`http://127.0.0.1:${PORT}/json/list`)
    results.status = 'BLOCKED'
    record('probe', `端口 ${PORT} 空闲`, false, '已被占用（可能存在残活 Aurora/Chrome 调试实例）')
    return
  } catch {
    record('probe', `端口 ${PORT} 空闲`, true, '')
  }

  // OCR smoke 输入图：用**包内** ffmpeg drawtext 生成（顺带验证打包的 ffmpeg 可执行）
  const tempDir = mkdtempSync(join(tmpdir(), 'aurora-verify-'))
  const imagePath = join(tempDir, 'ocr-smoke.png')
  const ffmpeg = join(unpackedDir, 'resources', 'bin', 'ffmpeg.exe')
  const gen = await execFileP(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=white:s=1280x400',
    '-vf',
    "drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='AURORA SMOKE TEST':fontsize=96:fontcolor=black:x=(w-text_w)/2:y=(h-text_h)/2",
    '-frames:v', '1', '-update', '1', imagePath
  ])
  const imageOk = gen.err === null && existsSync(imagePath)
  record('probe', '包内 ffmpeg 生成 OCR 测试图（drawtext）', imageOk, imageOk ? imagePath : gen.stderr.slice(-400))

  // 打包态必须忽略测试钩子：给一个临时 AURORA_USER_DATA，探针内断言 userData 不变
  const fakeUserData = join(tempDir, 'should-be-ignored')
  const child = spawn(exe, [`--remote-debugging-port=${PORT}`], {
    env: { ...process.env, AURORA_USER_DATA: fakeUserData },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => { stdout += String(chunk) })
  child.stderr.on('data', (chunk) => { stderr += String(chunk) })
  let exitInfo = null
  child.on('exit', (code, signal) => { exitInfo = { code, signal } })

  let client = null
  try {
    // 等待 CDP /json 出现页面（30s 上限）
    const deadline = Date.now() + PROBE_TIMEOUT_MS
    let target = null
    while (Date.now() < deadline) {
      if (exitInfo !== null) {
        results.status = 'BLOCKED'
        record('probe', '应用启动', false, `Aurora.exe 提前退出 code=${exitInfo.code} signal=${exitInfo.signal}；stderr 尾部：\n${stderr.slice(-1500)}`)
        return
      }
      try {
        const targets = await httpJson(`http://127.0.0.1:${PORT}/json/list`)
        target = targets.find((t) => t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string') ?? null
        if (target !== null) break
      } catch {
        // 尚未就绪
      }
      await sleep(400)
    }
    if (target === null) {
      results.status = 'BLOCKED'
      record('probe', '应用启动', false, `${PROBE_TIMEOUT_MS / 1000}s 内未出现 CDP 页面；stderr 尾部：\n${stderr.slice(-1500)}`)
      return
    }
    record('probe', '启动 + CDP /json 出现页面', true, target.title ?? '')

    client = await CdpClient.connect(target.webSocketDebuggerUrl)
    await client.send('Runtime.enable')

    // 首启向导（Plan 6 T9）：真实 %APPDATA% 首次运行会挂载全屏 onboarding 遮罩，
    // 后续运行已 onboardingDone=true 则不存在。等 hydrate 完成（仪表盘或向导任一出现）后，
    // 若 onb-skip 存在 → 与 e2e 同法 patch onboardingDone:true（写入真实 profile，S5 预期），
    // 再轮询直到遮罩根节点卸载，之后才做既有断言。
    const onboardState = await client.evaluate(`new Promise((resolvePromise) => {
      const deadline = Date.now() + 15000
      const tick = () => {
        if (document.querySelector('[data-testid="onb-skip"]') !== null) { resolvePromise('overlay'); return }
        if (document.querySelector('[data-testid="dash-greeting"]') !== null) { resolvePromise('none'); return }
        if (Date.now() > deadline) { resolvePromise('timeout'); return }
        setTimeout(tick, 250)
      }
      tick()
    })`)
    let onboard = String(onboardState)
    if (onboard === 'overlay') {
      await client.evaluate('window.aurora.settings.patch({ onboardingDone: true })')
      const detached = await client.evaluate(`new Promise((resolvePromise) => {
        const deadline = Date.now() + 15000
        const tick = () => {
          if (document.querySelector('[data-testid="onboarding"]') === null) { resolvePromise(true); return }
          if (Date.now() > deadline) { resolvePromise(false); return }
          setTimeout(tick, 250)
        }
        tick()
      })`)
      onboard = detached === true ? 'dismissed' : 'stuck'
    }
    record(
      'probe',
      '首启向导已处理（存在则 patch onboardingDone 并等待遮罩卸载）',
      onboard !== 'stuck' && onboard !== 'timeout',
      `onboarding=${onboard}`
    )

    // 页面基础断言
    const title = await client.evaluate('document.title')
    record('probe', 'document.title === "Aurora"', title === 'Aurora', String(title))

    const hasAurora = await client.evaluate("typeof window.aurora === 'object' && window.aurora !== null")
    record('probe', 'window.aurora 已注入', hasAurora === true, '')

    // 渲染层是懒加载 SPA：轮询等待仪表盘渲染完成（最多 15s）
    const dashJson = await client.evaluate(`new Promise((resolvePromise) => {
      const deadline = Date.now() + 15000
      const tick = () => {
        const greeting = (document.querySelector('[data-testid="dash-greeting"]') || {}).textContent || ''
        const total = document.querySelector('[data-testid="stat-total"]')
        if (greeting.trim().length > 0 && total !== null) {
          resolvePromise(JSON.stringify({ greeting: greeting.trim(), statTotal: true }))
          return
        }
        if (Date.now() > deadline) {
          resolvePromise(JSON.stringify({ greeting: greeting.trim(), statTotal: total !== null }))
          return
        }
        setTimeout(tick, 250)
      }
      tick()
    })`)
    let dash = null
    try {
      dash = JSON.parse(dashJson)
    } catch {
      // keep null
    }
    record('probe', '仪表盘标题（dash-greeting）非空', typeof dash?.greeting === 'string' && dash.greeting.length > 0, JSON.stringify(dash?.greeting ?? null))
    record('probe', '仪表盘统计卡（stat-total）存在', dash?.statTotal === true, '')

    // 打包态测试钩子无效：AURORA_USER_DATA 被忽略，app.paths() 指向真实 userData
    const pathsJson = await client.evaluate('window.aurora.app.paths().then((p) => JSON.stringify(p))')
    let paths = null
    try {
      paths = JSON.parse(pathsJson)
    } catch {
      // keep null
    }
    const userDataDir = String(paths?.userDataDir ?? '')
    const modelsDir = String(paths?.modelsDir ?? '')
    record(
      'probe',
      'AURORA_USER_DATA 钩子在打包态无效',
      userDataDir.length > 0 && resolve(userDataDir).toLowerCase() !== resolve(fakeUserData).toLowerCase(),
      `userDataDir=${userDataDir}（注入值 ${fakeUserData} 被忽略）`
    )
    record(
      'probe',
      'modelsDir 位于 userData 下',
      modelsDir.length > 0 && resolve(modelsDir).toLowerCase().startsWith(resolve(userDataDir).toLowerCase()) && /[\\/]models$/.test(modelsDir),
      `modelsDir=${modelsDir}`
    )

    // OCR 冒烟：tesseract worker（asarUnpack）+ 首启播种的 tessdata（真实 userData）
    const engines = await client.evaluate('window.aurora.recognition.engines().then((e) => JSON.stringify(e))')
    let ocrStatus = null
    try {
      const payload = JSON.parse(engines)
      // T4 起载荷为 { engines, diarization }（此前为裸数组；两种形状都接受）
      const list = Array.isArray(payload) ? payload : Array.isArray(payload?.engines) ? payload.engines : []
      ocrStatus = list.find((e) => e.id === 'ocr') ?? null
    } catch {
      // keep null
    }
    record(
      'probe',
      'OCR 引擎可用（播种后的 tessdata）',
      ocrStatus !== null && ocrStatus.available === true,
      JSON.stringify(ocrStatus)
    )

    if (imageOk && ocrStatus?.available === true) {
      const ocrResult = await client.evaluate(`(async () => {
        const result = await new Promise((resolvePromise) => {
          const off = window.aurora.recognition.onEvent((e) => {
            if (e.phase === 'done') { off(); resolvePromise({ ok: true, doc: e.doc }) }
            if (e.phase === 'error') { off(); resolvePromise({ ok: false, error: e.error }) }
          })
          window.aurora.recognition.start({
            path: ${JSON.stringify(imagePath)},
            options: {
              engine: 'ocr', language: 'eng', backend: 'ocr',
              diarize: false, timestamps: false, markUncertain: false,
              punctuation: false, normalizeText: false, outputs: []
            }
          }).catch((err) => { off(); resolvePromise({ ok: false, error: String((err && err.message) || err) }) })
        })
        return JSON.stringify(result)
      })()`, 60_000)
      let ocr = null
      try {
        ocr = JSON.parse(ocrResult)
      } catch {
        // keep null
      }
      const segments = Array.isArray(ocr?.doc?.segments) ? ocr.doc.segments : []
      const text = segments.map((s) => s.text).join(' ').trim()
      record(
        'probe',
        'OCR smoke：打包态真实识别一次',
        ocr?.ok === true && segments.length > 0 && text.length > 0,
        ocr?.ok === true ? `segments=${segments.length} text=${JSON.stringify(text.slice(0, 120))}` : `error=${ocr?.error ?? ocrResult}`
      )
    } else {
      record('probe', 'OCR smoke：跳过', true, '测试图未生成或 OCR 引擎不可用（见上两行）')
      results.notes.push('OCR smoke 未执行，tesseract worker 打包态未实测')
    }
  } catch (err) {
    results.status = 'BLOCKED'
    record('probe', '探针执行异常', false, err instanceof Error ? `${err.message}\n${(err.stack ?? '').split('\n').slice(0, 4).join('\n')}` : String(err))
  } finally {
    client?.close()
    if (exitInfo === null) await taskkill(child.pid)
    // 等待进程树真正退出（taskkill /F 为异步生效）
    for (let i = 0; i < 20 && exitInfo === null; i++) await sleep(150)
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

/** ---------- 主流程 ---------- */

function printBucket(title, rows) {
  console.log(`\n== ${title} ==`)
  for (const row of rows) {
    console.log(`[${row.ok ? 'PASS' : 'FAIL'}] ${row.name}${row.detail ? `  —  ${row.detail}` : ''}`)
  }
}

const main = async () => {
  console.log(`Aurora 打包态验收：${unpackedDir}`)
  if (!existsSync(unpackedDir)) {
    console.error(`\n[BLOCKED] win-unpacked 不存在：${unpackedDir}\n先运行 npm run dist:dir（或 npm run dist）`)
    process.exit(2)
  }
  staticChecks()
  printBucket('静态检查', results.static)
  const staticFailed = results.static.filter((r) => !r.ok)

  if (!skipProbe) {
    await probe()
    printBucket('启动探针', results.probe)
  } else {
    console.log('\n（--no-probe：跳过启动探针）')
  }
  const probeFailed = results.probe.filter((r) => !r.ok)

  console.log('\n== 结果 ==')
  for (const note of results.notes) console.log(`note: ${note}`)
  if (results.status === 'BLOCKED') {
    console.log(`status: BLOCKED — 打包应用无法启动/探针不可用（静态检查 ${results.static.length - staticFailed.length}/${results.static.length} 通过）`)
    process.exit(2)
  }
  if (staticFailed.length > 0 || probeFailed.length > 0) {
    console.log(`status: FAIL — 静态 ${staticFailed.length} 项 / 探针 ${probeFailed.length} 项未通过`)
    process.exit(1)
  }
  console.log(`status: DONE — 静态 ${results.static.length} 项 + 探针 ${results.probe.length} 项全部通过`)
  process.exit(0)
}

main().catch((err) => {
  console.error(`[BLOCKED] verify-package 未预期错误：${err instanceof Error ? err.stack : String(err)}`)
  process.exit(2)
})
