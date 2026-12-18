import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 与 smoke/teleprompter/recognize/activity 相同：全新 userData，避免持久设置串扰；env 继承后覆盖测试变量。
function buildEnv(userDataDir: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  env.AURORA_USER_DATA = userDataDir
  return env
}

const FFMPEG = join(process.cwd(), 'resources', 'bin', 'ffmpeg.exe')

/** 3 行课程文本（text 后端逐行成段 → 3 段；识别默认输出 txt + srt 落 userData/exports）。 */
const LESSON_LINES = [
  'Good morning, everyone.',
  'Today we will practice the past tense.',
  'Listen carefully and repeat after me.'
]

/**
 * 旅程固定素材：
 * - lesson.txt：识别输入（text 引擎）；
 * - sine.wav：4s 440Hz 单声道，提词器「打开媒体」的练习音频（练习完成需累计 ≥3s 且 ≥80% = 3.2s）。
 */
function makeFixtures(root: string): { lesson: string; wav: string } {
  const lesson = join(root, 'lesson.txt')
  writeFileSync(lesson, `${LESSON_LINES.join('\n')}\n`, 'utf8')
  const wav = join(root, 'sine.wav')
  execFileSync(
    FFMPEG,
    [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=4',
      '-c:a',
      'pcm_s16le',
      wav
    ],
    { windowsHide: true }
  )
  return { lesson, wav }
}

/** 本地日 key（与渲染进程 lib/heatmap 的 toDateKey 同规则） */
function localDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

test.setTimeout(120_000)

/**
 * 真实用户旅程（Plan 5 T8，单实例串行，hermetic 临时 userData）：
 * 0. 首启向导（Plan 6 T9）：全新 profile 见 6 步向导 → 下一步 ×5 →「开始使用」→ 遮罩消失；
 * 1. 仪表盘基线：本周卡首次加载（空库 → 落盘空题集 + 缺口提示）、星罐 0；
 * 2. 识别：选 lesson.txt（text 引擎自动适配）→ 完成 toast → 结果面板（3 段 / 新材料）
 *    与 txt+srt 输出落 userData/exports；
 * 3. 提词器：「打开媒体」（dialog 桩 → 4s sine.wav）→ 波形就绪 → 导入识别导出的 SRT
 *    （dialog 桩 → exports/lesson.srt）→ 播放 1.2s + 跳末段播放 2.5s（累计 3.7s ≥ 80%）
 *    → 练习完成徽标 + practice.json 落 completed 记录；
 * 4. 回到识别结果「仅打开提词器」→ 仅文稿舞台（doc-only）；
 * 5. 记录页：分类 lesson-1 →「进入」重进提词器（仅文稿，正文 3 段）；
 * 6. 仪表盘：识别 1、积分 2、星罐 2；本周卡仍为初始空题集 → 缺口两行（2 课 + pre）；
 * 7. 日历页：年热力今日格 = 2（识别 1 + 练习 1）、月历今日圆点、大星罐 2 分、
 *    当日详情识别 1 / 练习 1。
 */
test('用户旅程：识别→提词器练习→积分星罐→记录重进→本周缺口→日历', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'aurora-e2e-journey-'))
  const fixtureDir = mkdtempSync(join(tmpdir(), 'aurora-e2e-journey-fixtures-'))
  const fixtures = makeFixtures(fixtureDir)
  const practiceFile = join(userDataDir, 'aurora', 'records', 'practice.json')
  /** 识别输出（txt 后端默认 txt+srt）——提词器导入的 SRT 即此文件 */
  const exportedSrt = join(userDataDir, 'aurora', 'exports', 'lesson.srt')
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({ args: ['.'], env: buildEnv(userDataDir) })
    const window = await app.firstWindow()

    // 步骤 0（Plan 6 T9 首启向导）：全新 profile 首窗必须出现 6 步向导——
    // 逐步走完「下一步 ×5 → 开始使用」，断言遮罩消失后旅程照常（后续流程不受影响）。
    await expect(window.getByTestId('onb-next')).toBeVisible({ timeout: 20_000 })
    await expect(window.getByTestId('onb-dot-1')).toHaveAttribute('aria-current', 'step')
    await expect(window.getByTestId('onb-skip')).toBeVisible()
    for (let i = 0; i < 5; i++) {
      await window.getByTestId('onb-next').click()
    }
    await expect(window.getByTestId('onb-dot-6')).toHaveAttribute('aria-current', 'step')
    await expect(window.getByTestId('onb-done')).toBeVisible()
    await window.getByTestId('onb-done').click()
    await expect(window.getByTestId('onboarding')).toHaveCount(0, { timeout: 20_000 })
    await expect(window.getByTestId('onb-skip')).toHaveCount(0)

    // e2e 桩：原生打开对话框按 kind 返回固定文件（沿用 teleprompter/recognize spec 的 handler 替换技术）
    await app.evaluate(({ ipcMain }, paths) => {
      ipcMain.removeHandler('dialog:open')
      ipcMain.handle('dialog:open', (_event, kind) => {
        if (kind === 'any') return Promise.resolve([paths.lesson])
        if (kind === 'media') return Promise.resolve([paths.wav])
        if (kind === 'transcript') return Promise.resolve([paths.transcript])
        return Promise.resolve([])
      })
    }, { lesson: fixtures.lesson, wav: fixtures.wav, transcript: exportedSrt })

    // 步骤 1：仪表盘基线——落地页本周卡首次加载（库空 → 首次抽取落盘空题集 + 缺口两行）
    await expect(window.getByTestId('dash-greeting')).toBeVisible({ timeout: 20_000 })
    await expect(window.getByTestId('week-set-card')).toBeVisible()
    await expect(window.getByTestId('week-loading')).toHaveCount(0, { timeout: 20_000 })
    await expect(window.getByTestId('week-shortage')).toBeVisible()
    await expect(window.getByTestId('star-jar')).toHaveAttribute('data-points', '0')

    // 步骤 2：识别 lesson.txt（text 引擎自动适配；后端 auto 按扩展名路由）
    await window.getByTestId('nav-recognize').click()
    await expect(window.getByTestId('recognize-dropzone')).toBeVisible({ timeout: 20_000 })
    await window.getByTestId('recognize-open').click()
    await expect(window.getByTestId('file-chip')).toContainText('lesson.txt')
    await expect(window.getByTestId('engine-select')).toHaveValue('text')
    await expect(window.getByTestId('start-btn')).toBeEnabled()
    await window.getByTestId('start-btn').click()
    await expect(window.getByTestId('recognize-toast')).toContainText('已收录入识别记录', {
      timeout: 20_000
    })
    await expect(window.getByTestId('recognize-toast-dup')).toHaveCount(0)
    await expect(window.getByTestId('result-panel')).toBeVisible()
    await expect(window.getByTestId('result-segment')).toHaveCount(LESSON_LINES.length)
    await expect(window.getByTestId('material-badge')).toContainText('新材料')
    await expect(window.getByTestId('open-only')).toBeVisible()
    // 输出已落 userData/exports（txt + srt）——srt 稍后作为提词器字幕导入源
    await expect.poll(() => existsSync(exportedSrt), { timeout: 10_000 }).toBe(true)

    // 步骤 3：提词器——打开媒体（4s sine.wav）→ 波形 → 导入识别导出的 SRT → 练习 ≥80%
    await window.getByTestId('nav-teleprompter').click()
    await expect(window.getByTestId('tp-dropzone')).toBeVisible({ timeout: 20_000 })
    await window.getByTestId('tp-open-media').click()
    await expect(window.getByTestId('tp-title')).toContainText('sine.wav', { timeout: 20_000 })
    await expect(window.locator('[data-testid="waveform"] canvas')).toHaveCount(1)
    await window.getByTestId('ie-import').click()
    await expect(window.getByTestId('ie-toast')).toBeVisible({ timeout: 10_000 })
    await expect(window.getByTestId('karaoke-segment')).toHaveCount(LESSON_LINES.length)
    await expect(window.getByTestId('karaoke-word').first()).toBeVisible()
    // 练习：前 1.2s + 跳末段（tp-fwd5 触发 ended → 重播）2.5s；累计 3.7s ≥ 3.2s（80% of 4s）
    await window.getByTestId('tp-toggle').click()
    await window.waitForTimeout(1200)
    await window.getByTestId('tp-toggle').click()
    await window.getByTestId('tp-fwd5').click()
    await window.getByTestId('tp-toggle').click()
    await window.waitForTimeout(2500)
    await window.getByTestId('tp-toggle').click()
    await expect(window.getByTestId('practice-flash')).toBeVisible({ timeout: 5_000 })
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

    // 步骤 4：回到识别结果「仅打开提词器」→ 清媒体后仅文稿舞台
    await window.getByTestId('nav-recognize').click()
    await expect(window.getByTestId('result-panel')).toBeVisible({ timeout: 10_000 })
    await window.getByTestId('open-only').click()
    await expect(window.getByTestId('tp-doconly')).toBeVisible({ timeout: 10_000 })
    await expect(window.getByTestId('karaoke-segment')).toHaveCount(LESSON_LINES.length)

    // 步骤 5：记录页——分类 lesson-1（本周抽题池）→「进入」重进提词器（文本源仅文稿）
    await window.getByTestId('nav-records').click()
    await expect(window.getByTestId('records-page')).toBeVisible()
    await expect(window.getByTestId('record-row')).toHaveCount(1, { timeout: 10_000 })
    await expect(window.getByTestId('record-title').first()).toHaveText('lesson')
    await expect(window.getByTestId('record-engine').first()).toHaveText('text')
    await window.getByTestId('record-category').selectOption('lesson-1')
    await expect(window.getByTestId('record-category')).toHaveValue('lesson-1')
    await window.getByTestId('record-enter').click()
    await expect(window.getByTestId('tp-doconly')).toBeVisible({ timeout: 10_000 })
    await expect(window.getByTestId('karaoke-segment')).toHaveCount(LESSON_LINES.length)

    // 步骤 6：仪表盘——识别 1、积分 2（识别+1 / 练习完成+1）、星罐 2 分；
    // 本周卡仍是启动时的空题集 → 缺口两行（还需 2 篇课文 + 1 篇 pre）
    await window.getByTestId('nav-dashboard').click()
    await expect(window.getByTestId('stat-total')).toBeVisible({ timeout: 20_000 })
    const readNumber = async (testId: string): Promise<number> => {
      const text = await window.getByTestId(testId).textContent()
      const match = (text ?? '').match(/\d+/)
      return match === null ? Number.NaN : Number(match[0])
    }
    await expect.poll(async () => await readNumber('stat-total'), { timeout: 20_000 }).toBe(1)
    await expect.poll(async () => await readNumber('stat-points'), { timeout: 20_000 }).toBe(2)
    await expect(window.getByTestId('star-jar')).toHaveAttribute('data-points', '2')
    await expect(window.getByTestId('week-set-card')).toBeVisible()
    await expect(window.getByTestId('week-loading')).toHaveCount(0, { timeout: 20_000 })
    await expect(window.getByTestId('week-shortage')).toBeVisible()
    await expect(window.getByTestId('week-shortage-lessons')).toBeVisible()
    await expect(window.getByTestId('week-shortage-pre')).toBeVisible()

    // 步骤 7：日历页——今日热力 = 2（识别 1 + 练习 1）、星罐 2 分、当日详情识别/练习各 1
    await window.getByTestId('nav-calendar').click()
    await expect(window.getByTestId('calendar-page')).toBeVisible({ timeout: 20_000 })
    await expect(window.getByTestId(/^heat-cell-/)).toHaveCount(371, { timeout: 20_000 })
    const today = localDateKey(new Date())
    await expect(window.getByTestId(`heat-cell-${today}`)).toHaveAttribute(
      'title',
      `${today} · 2`,
      { timeout: 20_000 }
    )
    await expect(window.getByTestId(`heat-cell-${today}`)).toHaveClass(/heat-[1-4]/)
    await expect(window.getByTestId(`month-cell-${today}`)).toHaveAttribute('data-today', 'true')
    await expect(window.getByTestId(`month-dot-${today}`)).toBeVisible()
    const jar = window.getByTestId('jar-slot')
    await expect(jar).toBeVisible()
    await expect
      .poll(
        async () =>
          (await jar.getByTestId('jar3d').count()) + (await jar.getByTestId('jar3d-fallback').count()),
        { timeout: 20_000 }
      )
      .toBe(1)
    await expect(window.getByTestId('jar-points')).toHaveText('2')
    await expect(window.getByTestId('day-detail-recognitions')).toContainText('1')
    await expect(window.getByTestId('day-detail-practices')).toContainText('1')
  } finally {
    await app?.close()
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
