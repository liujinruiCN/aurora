import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator
} from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dismissOnboarding } from './helpers/dismiss-onboarding'

// 与 smoke/teleprompter/recognize 相同：全新 userData，避免持久设置串扰；env 继承后覆盖测试变量。
function buildEnv(userDataDir: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  env.AURORA_USER_DATA = userDataDir
  return env
}

const TITLES = ['a', 'b', 'c', 'd'] as const

/**
 * 四篇互异课程文本（文本后端逐行成段 → 段落数 = 3，指纹互异 → 四条独立记录/材料）：
 * a/b 走课池（lesson-1 / lesson-2）、c 走 pre 池（pre-intro）、d 归 other（不入抽题池）。
 */
const FIXTURE_LINES: Record<(typeof TITLES)[number], string[]> = {
  a: ['Lesson A opens the week.', 'Lesson A second sentence.', 'Lesson A closing line.'],
  b: ['Lesson B reviews the past tense.', 'Lesson B second sentence.', 'Lesson B closing line.'],
  c: ['Pre intro: my name is Aurora.', 'Pre intro: I am a learner.', 'Pre intro: nice to meet you.'],
  d: ['Other note, not in any pool.', 'Other note, second sentence.', 'Other note, closing line.']
}

function makeFixtures(root: string): Record<(typeof TITLES)[number], string> {
  const fixtures = {} as Record<(typeof TITLES)[number], string>
  for (const title of TITLES) {
    const path = join(root, `${title}.txt`)
    writeFileSync(path, `${FIXTURE_LINES[title].join('\n')}\n`, 'utf8')
    fixtures[title] = path
  }
  return fixtures
}

/** 本地日 key（与渲染进程 lib/heatmap 的 toDateKey 同规则） */
function localDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

test.setTimeout(180_000)

/**
 * 活动全链路（Plan 4 T9，文本后端，无 whisper 依赖）：
 * 1. 初始落地页（仪表盘）本周卡照常加载 → 此刻库空 → 主进程落盘「空题集」；
 * 2. 识别页依次导入并识别 a/b/c/d（四篇互异文本 → 4 条记录、4 次识别）；
 * 3. 记录页按标题把材料分类为 lesson-1 / lesson-2 / pre-intro / other；
 * 4. 回到仪表盘：本周卡仍是步骤 1 的过期空题集 → 缺口提示；点「重抽」两步确认后
 *    2 课 + 1 pre（a、b、c），再抽一次仍 2+1；
 * 5. 日历页：371 热力格、今日格 active（识别 4 次）、星罐就位（canvas 或静态降级）、
 *    月历今日圆点、点另一月热力格切换选中日；
 * 6. 积分口径：识别 4 + 练习 0 → 总识别 4、积分 4（可见数字一致）。
 */
test('活动链路：四篇文本识别 → 分类 → 本周抽题 → 日历热力/星罐/积分', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'aurora-e2e-activity-'))
  const fixtureDir = mkdtempSync(join(tmpdir(), 'aurora-e2e-activity-fixtures-'))
  const fixtures = makeFixtures(fixtureDir)
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({ args: ['.'], env: buildEnv(userDataDir) })
    const window = await app.firstWindow()
    // 首启向导（Plan 6 T9）：先经 settings patch 关闭，后续断言与点击不被遮罩阻挡
    await dismissOnboarding(window)

    // e2e 桩：原生打开对话框按调用次序返回 a.txt → b.txt → c.txt → d.txt（沿用 recognize spec 队列模式）
    await app.evaluate(({ ipcMain }, paths) => {
      const queue = [...paths]
      ipcMain.removeHandler('dialog:open')
      ipcMain.handle('dialog:open', () =>
        Promise.resolve([queue.length > 1 ? (queue.shift() as string) : (queue[0] as string)])
      )
    }, TITLES.map((title) => fixtures[title]))

    // 步骤 1：初始落地页（仪表盘）。等本周卡加载完成——此刻库为空，「首次抽取」落盘空题集。
    await expect(window.getByTestId('dash-greeting')).toBeVisible({ timeout: 20_000 })
    await expect(window.getByTestId('week-set-card')).toBeVisible()
    await expect(window.getByTestId('week-loading')).toHaveCount(0, { timeout: 20_000 })
    await expect(window.getByTestId('week-error')).toHaveCount(0)
    await expect(window.getByTestId('week-row-lesson')).toHaveCount(0)
    await expect(window.getByTestId('week-shortage')).toBeVisible()

    // 步骤 2：识别页四连：选文件 → text 引擎自动适配 → start → 完成 toast → 「再识别一段」复位
    await window.getByTestId('nav-recognize').click()
    await expect(window.getByTestId('recognize-dropzone')).toBeVisible({ timeout: 20_000 })
    await expect(window.getByTestId('engine-select')).toHaveValue('whisper-base')
    for (const [index, title] of TITLES.entries()) {
      if (index > 0) {
        await window.getByTestId('recognize-again').click()
        await expect(window.getByTestId('recognize-dropzone')).toBeVisible()
        await expect(window.getByTestId('recognize-toast')).toHaveCount(0)
      }
      await window.getByTestId('recognize-open').click()
      await expect(window.getByTestId('file-chip')).toContainText(`${title}.txt`)
      await expect(window.getByTestId('engine-select')).toHaveValue('text')
      await expect(window.getByTestId('start-btn')).toBeEnabled()
      await window.getByTestId('start-btn').click()
      await expect(window.getByTestId('recognize-toast')).toContainText('已收录入识别记录', {
        timeout: 20_000
      })
      await expect(window.getByTestId('recognize-toast-dup')).toHaveCount(0)
      await expect(window.getByTestId('result-panel')).toBeVisible()
      await expect(window.getByTestId('result-segment')).toHaveCount(FIXTURE_LINES[title].length)
      await expect(window.getByTestId('material-badge')).toContainText('新材料')
    }

    // 步骤 3：记录页 4 行；按标题定位行，用下拉写分类（select by value，poll 行内回显）
    await window.getByTestId('nav-records').click()
    await expect(window.getByTestId('records-page')).toBeVisible()
    await expect(window.getByTestId('record-row')).toHaveCount(4, { timeout: 10_000 })

    const rowByTitle = (title: string): Locator =>
      window.getByTestId('record-row').filter({
        has: window.getByTestId('record-title').filter({ hasText: new RegExp(`^${title}$`) })
      })

    const assignments = [
      ['a', 'lesson-1'],
      ['b', 'lesson-2'],
      ['c', 'pre-intro'],
      ['d', 'other']
    ] as const
    for (const [title, category] of assignments) {
      const row = rowByTitle(title)
      await expect(row).toHaveCount(1)
      await expect(row.getByTestId('record-title')).toHaveText(title)
      await row.getByTestId('record-category').selectOption(category)
      await expect(row.getByTestId('record-category')).toHaveValue(category)
    }

    // 步骤 4：回仪表盘。本周卡挂载重拉 week:get —— 仍是步骤 1 的过期空题集 → 缺口提示。
    await window.getByTestId('nav-dashboard').click()
    await expect(window.getByTestId('week-set-card')).toBeVisible()
    await expect(window.getByTestId('week-loading')).toHaveCount(0, { timeout: 20_000 })
    await expect(window.getByTestId('week-row-lesson')).toHaveCount(0)
    await expect(window.getByTestId('week-row-pre')).toHaveCount(0)
    await expect(window.getByTestId('week-shortage')).toBeVisible()
    await expect(window.getByTestId('week-shortage-lessons')).toBeVisible()
    await expect(window.getByTestId('week-shortage-pre')).toBeVisible()

    // 重抽（两步确认）→ 主进程按当前分类现抽：lesson-1(a) + lesson-2(b) + pre-intro(c)
    const redraw = async (): Promise<void> => {
      await window.getByTestId('week-redraw').click()
      await window.getByTestId('week-redraw-confirm').click()
      await expect(window.getByTestId('week-row-lesson')).toHaveCount(2, { timeout: 10_000 })
      await expect(window.getByTestId('week-row-pre')).toHaveCount(1)
      await expect(window.getByTestId('week-shortage')).toHaveCount(0)
      await expect(window.getByTestId('week-row-removed')).toHaveCount(0)
      const lessonTitles = (await window.getByTestId('week-row-lesson').allTextContents()).sort()
      expect(lessonTitles).toEqual(['a', 'b'])
      await expect(window.getByTestId('week-row-pre')).toHaveText('c')
    }
    await redraw()
    // 再次重抽仍 2+1（抽序可能变化；池内唯一分类时标题集合不变）
    await redraw()

    // 步骤 5：日历页
    await window.getByTestId('nav-calendar').click()
    await expect(window.getByTestId('calendar-page')).toBeVisible({ timeout: 20_000 })

    // 年热力：53 周 × 7 天 = 371 格；今日格计数 = 识别 4 + 练习 0 → 非 0 档
    await expect(window.getByTestId(/^heat-cell-/)).toHaveCount(371, { timeout: 20_000 })
    const today = localDateKey(new Date())
    const todayCell = window.getByTestId(`heat-cell-${today}`)
    await expect(todayCell).toHaveAttribute('title', `${today} · 4`)
    await expect(todayCell).toHaveClass(/heat-[1-4]/)

    // 星罐区：3D 罐（WebGL 可用）或静态降级罐二选一；积分 = 4
    const jar = window.getByTestId('jar-slot')
    await expect(jar).toBeVisible()
    await expect
      .poll(
        async () =>
          (await jar.getByTestId('jar3d').count()) + (await jar.getByTestId('jar3d-fallback').count()),
        { timeout: 20_000 }
      )
      .toBe(1)
    if ((await jar.getByTestId('jar3d').count()) === 1) {
      await expect
        .poll(async () => await jar.locator('canvas').count(), { timeout: 20_000 })
        .toBeGreaterThan(0)
    }
    await expect(window.getByTestId('jar-points')).toHaveText('4')

    // 月历：今日格 + 计数圆点
    await expect(window.getByTestId(`month-cell-${today}`)).toHaveAttribute('data-today', 'true')
    await expect(window.getByTestId(`month-dot-${today}`)).toBeVisible()

    // 无「下月」按钮：点另一个月的热力格切换选中日 → 日详情日期头随选中更新
    const now = new Date()
    const otherDay = localDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 40))
    expect(otherDay.slice(0, 7)).not.toBe(today.slice(0, 7))
    await expect(window.getByTestId(`heat-cell-${otherDay}`)).toBeVisible()
    await window.getByTestId(`heat-cell-${otherDay}`).click()
    await expect(window.getByTestId('day-detail-date')).toHaveText(otherDay)
    await expect(window.getByTestId('day-detail-recognitions')).toContainText('0')

    // 步骤 6：仪表盘点数 = 识别 4 + 练习 0 → 累计识别 4、积分 4（可见数字一致）
    await window.getByTestId('nav-dashboard').click()
    await expect(window.getByTestId('stat-total')).toBeVisible({ timeout: 20_000 })
    const readNumber = async (testId: string): Promise<number> => {
      const text = await window.getByTestId(testId).textContent()
      const match = (text ?? '').match(/\d+/)
      return match === null ? Number.NaN : Number(match[0])
    }
    await expect.poll(async () => await readNumber('stat-total'), { timeout: 20_000 }).toBe(4)
    await expect.poll(async () => await readNumber('stat-points'), { timeout: 20_000 }).toBe(4)
    // 回到仪表盘后本周卡重新挂载：已持久化的 2+1 题集仍在（导航重挂载重拉验证）
    await expect(window.getByTestId('week-row-lesson')).toHaveCount(2, { timeout: 20_000 })
    await expect(window.getByTestId('week-row-pre')).toHaveCount(1)
  } finally {
    await app?.close()
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
