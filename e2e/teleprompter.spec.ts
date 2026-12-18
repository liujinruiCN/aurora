import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dismissOnboarding } from './helpers/dismiss-onboarding'

// 与 smoke 相同：全新 userData，避免持久设置串扰；env 继承后覆盖测试变量。
function buildEnv(userDataDir: string, extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  env.AURORA_USER_DATA = userDataDir
  return { ...env, ...extra }
}

const FFMPEG = join(process.cwd(), 'resources', 'bin', 'ffmpeg.exe')

/** 3s 440Hz 单声道 wav（44100Hz）+ 覆盖 0–3s 的两段词级 JSON 转写。 */
function makeFixtures(root: string): { wav: string; transcript: string; exportPath: string } {
  const wav = join(root, 'practice.wav')
  execFileSync(
    FFMPEG,
    [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=3',
      '-c:a',
      'pcm_s16le',
      wav
    ],
    { windowsHide: true }
  )
  const transcript = join(root, 'practice.json')
  const doc = {
    version: 1,
    language: 'en',
    segments: [
      {
        text: 'Hello world',
        start: 0,
        end: 1.5,
        words: [
          { text: 'Hello', start: 0, end: 0.75 },
          { text: 'world', start: 0.75, end: 1.5 }
        ]
      },
      {
        text: 'Follow the rhythm',
        start: 1.5,
        end: 3,
        words: [
          { text: 'Follow', start: 1.5, end: 2 },
          { text: 'the', start: 2, end: 2.5 },
          { text: 'rhythm', start: 2.5, end: 3 }
        ]
      }
    ]
  }
  writeFileSync(transcript, JSON.stringify(doc, null, 2), 'utf8')
  return { wav, transcript, exportPath: join(root, 'export.srt') }
}

test.setTimeout(120_000)

test('打开媒体、导入转写、卡拉 OK 高亮、导出 SRT 与练习上报', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'aurora-e2e-tp-'))
  const fixtureDir = mkdtempSync(join(tmpdir(), 'aurora-e2e-fixtures-'))
  const fixtures = makeFixtures(fixtureDir)
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      // 以包根为入口（而非 out/main/index.js）：app.getAppPath() 才指向项目根，
      // resolveBinsDir 才能找到 resources/bin（媒体 probe 依赖 ffprobe）。
      args: ['.'],
      env: buildEnv(userDataDir, {
        AURORA_OPEN_FILE: fixtures.wav,
        AURORA_DIALOG_SAVE_PATH: fixtures.exportPath
      })
    })
    const window = await app.firstWindow()
    // 首启向导（Plan 6 T9）：先经 settings patch 关闭，后续断言与点击不被遮罩阻挡
    await dismissOnboarding(window)

    // 进入提词器页面：preload 暂存 AURORA_OPEN_FILE 广播，挂载后补发
    await window.getByTestId('nav-teleprompter').click()
    await expect(window.getByTestId('tp-title')).toContainText('practice.wav', { timeout: 20_000 })
    // 波形 canvas 存在（peaks 已就绪）
    await expect(window.locator('[data-testid="waveform"] canvas')).toHaveCount(1)

    // e2e 桩：把原生打开对话框换成固定返回转写文件（不改产品代码）
    await app.evaluate(({ ipcMain }, transcriptPath) => {
      ipcMain.removeHandler('dialog:open')
      ipcMain.handle('dialog:open', () => Promise.resolve([transcriptPath]))
    }, fixtures.transcript)

    // 导入转写 → 舞台出现词级 span
    await window.getByTestId('ie-import').click()
    await expect(window.getByTestId('karaoke-word').first()).toBeVisible({ timeout: 10_000 })

    // 播放 1.2s 后暂停：应有活动词且进度 --p > 0
    await window.getByTestId('tp-toggle').click()
    await window.waitForTimeout(1200)
    await window.getByTestId('tp-toggle').click()
    const progress = await window.evaluate<string | null>(
      `(() => {
        const el = document.querySelector('[data-testid="karaoke-word"].karaoke-active');
        return el ? el.style.getPropertyValue('--p') : null;
      })()`
    )
    expect(progress, 'paused playback should leave one karaoke-active word').not.toBeNull()
    expect(Number(progress)).toBeGreaterThan(0)

    // 导出 SRT（AURORA_DIALOG_SAVE_PATH 桩：主进程直写文件）
    await window.getByTestId('export-format').selectOption('srt')
    await window.getByTestId('export-btn').click()
    await expect.poll(() => existsSync(fixtures.exportPath), { timeout: 10_000 }).toBe(true)
    const srt = readFileSync(fixtures.exportPath, 'utf8')
    expect(srt).toContain('-->')
    expect(srt).toContain('Hello world')
    await expect(window.getByTestId('ie-toast')).toBeVisible()

    // 听满 ≥80%：前 1.2s + 后 2.5s（累计 ≥3s，封顶 3s → 100%）
    await window.getByTestId('tp-fwd5').click()
    await window.getByTestId('tp-toggle').click()
    await window.waitForTimeout(2500)
    await window.getByTestId('tp-toggle').click()

    // 练习记录落到临时 userData：<userData>/aurora/records/practice.json
    const practiceFile = join(userDataDir, 'aurora', 'records', 'practice.json')
    await expect
      .poll(
        () => {
          try {
            const records = JSON.parse(readFileSync(practiceFile, 'utf8')) as Array<{
              completed?: boolean
            }>
            return records.some((record) => record.completed === true)
          } catch {
            return false
          }
        },
        { timeout: 15_000 }
      )
      .toBe(true)
  } finally {
    await app?.close()
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
