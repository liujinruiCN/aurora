import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dismissOnboarding } from './helpers/dismiss-onboarding'

// 与 smoke/teleprompter 相同：全新 userData，避免持久设置串扰；env 继承后覆盖测试变量。
function buildEnv(userDataDir: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  env.AURORA_USER_DATA = userDataDir
  return env
}

/**
 * 课程文本：3 行英文（text 后端逐行成段 → 段落数 = 3；words 为空，T8 按 Q21 送入路由）。
 * lesson2.txt 与 lesson.txt 内容完全一致：文本指纹相同 → 第二次识别 isNewMaterial=false。
 */
const LESSON_LINES = [
  'Good morning, everyone.',
  'Today we will practice the past tense.',
  'Listen carefully and repeat after me.'
]

function makeFixtures(root: string): { lesson: string; lesson2: string } {
  const content = `${LESSON_LINES.join('\n')}\n`
  const lesson = join(root, 'lesson.txt')
  writeFileSync(lesson, content, 'utf8')
  const lesson2 = join(root, 'lesson2.txt')
  writeFileSync(lesson2, content, 'utf8')
  return { lesson, lesson2 }
}

test.setTimeout(120_000)

/**
 * 识别全链路（文本后端，无 whisper 依赖）：
 * 选择 lesson.txt → text 引擎自动适配 + 后端 auto → 完成 toast → 结果面板（3 段、2 个输出）
 * → 输出落 userData/exports → 仅打开提词器（无词正文不内插，舞台按伪词级时间渲染 3 段）
 * → 记录页 1 条 → 再识别同内容 lesson2.txt → 同文提示 → 记录页 2 条 + 「同文重录」徽标。
 */
test('文本识别全链路：结果面板、仅打开提词器、记录页同文去重', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'aurora-e2e-rec-'))
  const fixtureDir = mkdtempSync(join(tmpdir(), 'aurora-e2e-fixtures-'))
  const fixtures = makeFixtures(fixtureDir)
  const exportsDir = join(userDataDir, 'aurora', 'exports')
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({ args: ['.'], env: buildEnv(userDataDir) })
    const window = await app.firstWindow()
    // 首启向导（Plan 6 T9）：先经 settings patch 关闭，后续断言与点击不被遮罩阻挡
    await dismissOnboarding(window)

    // e2e 桩：原生打开对话框按调用次序返回 lesson.txt → lesson2.txt（沿用 teleprompter spec 技术）
    await app.evaluate(({ ipcMain }, paths) => {
      const queue = [...paths]
      ipcMain.removeHandler('dialog:open')
      ipcMain.handle('dialog:open', () =>
        Promise.resolve([queue.length > 1 ? (queue.shift() as string) : (queue[0] as string)])
      )
    }, [fixtures.lesson, fixtures.lesson2])

    // 识别页初始：默认引擎 whisper-base、后端 auto（未选文件前不切换）
    await window.getByTestId('nav-recognize').click()
    await expect(window.getByTestId('recognize-dropzone')).toBeVisible({ timeout: 20_000 })
    await expect(window.getByTestId('engine-select')).toHaveValue('whisper-base')
    await expect(window.getByTestId('backend-auto')).toBeChecked()

    // 选择 lesson.txt：setFile 自动切到兼容引擎 text；后端保持 auto（服务端按扩展名路由 text）
    await window.getByTestId('recognize-open').click()
    await expect(window.getByTestId('file-chip')).toContainText('lesson.txt')
    await expect(window.getByTestId('engine-select')).toHaveValue('text')
    await expect(window.getByTestId('backend-auto')).toBeChecked()
    await expect(window.getByTestId('start-btn')).toBeEnabled()
    await window.getByTestId('start-btn').click()

    // 完成 toast + 结果面板：3 段（逐行）、2 个输出（txt+srt）、新材料徽标
    await expect(window.getByTestId('recognize-toast')).toContainText('已收录入识别记录', {
      timeout: 20_000
    })
    await expect(window.getByTestId('recognize-toast-dup')).toHaveCount(0)
    await expect(window.getByTestId('result-panel')).toBeVisible()
    await expect(window.getByTestId('result-segment')).toHaveCount(LESSON_LINES.length)
    await expect(window.getByTestId('output-item')).toHaveCount(2)
    await expect(window.getByTestId('material-badge')).toContainText('新材料')
    // 文本无词正文：主「送入提词器播放」让位给「TTS 合成后练习」+ 始终存在的「仅打开提词器」
    await expect(window.getByTestId('send-to-teleprompter')).toHaveCount(0)
    await expect(window.getByTestId('tts-practice')).toBeVisible()
    await expect(window.getByTestId('open-only')).toBeVisible()
    // 输出已落 userData/exports：lesson.txt + lesson.srt
    await expect.poll(() => existsSync(join(exportsDir, 'lesson.txt')), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => existsSync(join(exportsDir, 'lesson.srt')), { timeout: 10_000 }).toBe(true)

    // 仅打开提词器：路由切换 + 仅文稿舞台；openTranscript 为无词段落补伪词级时间 → 3 段渲染
    await window.getByTestId('open-only').click()
    await expect(window.getByTestId('tp-doconly')).toBeVisible({ timeout: 10_000 })
    await expect(window.getByTestId('display-bar')).toBeVisible()
    await expect(window.getByTestId('karaoke-segment')).toHaveCount(LESSON_LINES.length)
    await expect(window.getByTestId('karaoke-word').first()).toBeVisible()

    // 记录页：1 条记录（lesson / text 引擎）
    await window.getByTestId('nav-records').click()
    await expect(window.getByTestId('records-page')).toBeVisible()
    await expect(window.getByTestId('record-row')).toHaveCount(1)
    await expect(window.getByTestId('record-title').first()).toHaveText('lesson')
    await expect(window.getByTestId('record-engine').first()).toHaveText('text')

    // 回到识别页：结果仍在（store 持久）→「再识别一段」复位 → 选 lesson2.txt（同内容）
    await window.getByTestId('nav-recognize').click()
    await expect(window.getByTestId('recognize-again')).toBeVisible({ timeout: 10_000 })
    await window.getByTestId('recognize-again').click()
    await expect(window.getByTestId('recognize-dropzone')).toBeVisible()
    await expect(window.getByTestId('recognize-toast')).toHaveCount(0)
    await window.getByTestId('recognize-open').click()
    await expect(window.getByTestId('file-chip')).toContainText('lesson2.txt')
    await expect(window.getByTestId('start-btn')).toBeEnabled()
    await window.getByTestId('start-btn').click()

    // 同文材料：完成 toast + 附加「同文材料已存在」提示 + 已存在材料徽标
    await expect(window.getByTestId('recognize-toast')).toContainText('已收录入识别记录', {
      timeout: 20_000
    })
    await expect(window.getByTestId('recognize-toast-dup')).toContainText('同文材料已存在')
    await expect(window.getByTestId('result-panel')).toBeVisible()
    await expect(window.getByTestId('material-badge')).toContainText('已存在材料')
    await expect.poll(() => existsSync(join(exportsDir, 'lesson2.srt')), { timeout: 10_000 }).toBe(true)

    // 记录页：2 条记录 + 同材料徽标（较早一条「首录」、较新一条「同文重录 ×2」）
    await window.getByTestId('nav-records').click()
    await expect(window.getByTestId('records-page')).toBeVisible()
    await expect(window.getByTestId('record-row')).toHaveCount(2, { timeout: 10_000 })
    await expect(window.getByTestId('record-badge-dedupe')).toBeVisible()
    await expect(window.getByTestId('record-badge-dedupe')).toContainText('同文重录')
    await expect(window.getByTestId('record-badge-first')).toBeVisible()
  } finally {
    await app?.close()
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
