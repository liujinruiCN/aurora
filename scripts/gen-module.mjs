#!/usr/bin/env node
/**
 * 模块脚手架（Plan 5 T2）：为 Aurora 生成一个新模块的最小骨架。
 *
 *   node scripts/gen-module.mjs <id> [--title-zh 中文名] [--title-en English] [--dir <repoRoot>]
 *
 * 动作：
 * - 生成 src/renderer/src/modules/<id>/{manifest.ts,page.tsx,module.test.tsx}；
 * - 向 src/renderer/src/modules/registry.tsx 插入 import + lazy 注册项
 *   （`// @gen-module:<id>` 幂等标记），order 取现有最大值 + 1；
 * - 向 zh-CN / en-US locales 插入 `<id>: { title }` 命名空间（recognize 之后）
 *   与 nav.<id> 侧栏文案（titleKey = nav.<id>，与既有模块一致）；
 * - --dir 覆盖仓库根目录（测试用临时目录）；目标文件缺失、id 非法或已存在时
 *   给出明确报错并以非 0 退出（不产生任何写入）。
 *
 * 幂等策略：同一 id 只允许生成一次；重复运行直接报错，不做合并。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/
const ID_MAX_LENGTH = 21 // 目录名 / 路由 / IPC 通道的公共长度预算
const USAGE =
  '用法: node scripts/gen-module.mjs <id> [--title-zh 中文名] [--title-en English] [--dir <repoRoot>]'

/** 统一错误出口：usage=true 时附带用法（参数问题）；否则只报原因（如「已存在」） */
function fail(message, usage = false) {
  console.error(`gen-module: ${message}`)
  if (usage) console.error(USAGE)
  process.exit(1)
}

function parseArgs(argv) {
  const options = { id: null, titleZh: null, titleEn: null, dir: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--title-zh' || arg === '--title-en' || arg === '--dir') {
      const value = argv[i + 1]
      if (value === undefined || value === '' || value.startsWith('--')) {
        fail(`参数 ${arg} 缺少取值`, true)
      }
      i += 1
      if (arg === '--title-zh') options.titleZh = value
      else if (arg === '--title-en') options.titleEn = value
      else options.dir = value
      continue
    }
    if (arg.startsWith('--')) fail(`未知参数 ${arg}`, true)
    if (options.id !== null) fail(`多余的参数 ${arg}`, true)
    options.id = arg
  }
  if (options.id === null) fail('缺少模块 id', true)
  return options
}

/** id → camelCase（registry 内的 import 标识前缀）：word-card → wordCard */
function camelCase(id) {
  return id.replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase())
}

/** id → PascalCase（React 组件名）：word-card → WordCard */
function pascalCase(id) {
  const camel = camelCase(id)
  return camel.charAt(0).toUpperCase() + camel.slice(1)
}

/** TS 单引号字符串字面量（转义反斜杠/单引号/换行，与项目 locale 文件风格一致） */
function tsString(value) {
  return `'${value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')}'`
}

// ---------------------------------------------------------------------------
// 模板
// ---------------------------------------------------------------------------
function manifestSource({ id, order }) {
  return `import type { ModuleManifest } from '../manifest'

/**
 * ${id} 模块声明（scripts/gen-module.mjs 生成，字段含义见 docs/modules-dev.md）。
 * titleKey 走 nav 命名空间；route/order 改动会同步影响侧栏与路由。
 */
export const manifest: ModuleManifest = {
  id: '${id}',
  order: ${order},
  route: '/${id}',
  icon: 'presentation', // TODO: 换成自己的图标（先登记 modules/manifest.ts 的 IconName 与 modules/icons.ts）
  titleKey: 'nav.${id}'
  // descriptionKey: 'dashboard.card${pascalCase(id)}', // 需要出现在 Dashboard 卡片区时启用，并补 dashboard 命名空间文案
}
`
}

function pageSource({ id }) {
  return `import { useTranslation } from 'react-i18next'
import { Card } from '../../components/ui/card'

/**
 * ${id} 模块占位页（scripts/gen-module.mjs 生成）。
 * 标题走 i18n（${id}.title），配色只用设计令牌（bg-surface-1 / text-primary 等），
 * 暗/亮主题自动适配。把下面的占位内容替换成真实功能即可。
 */
export default function ${pascalCase(id)}Page(): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div data-testid="${id}-page" className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <h2 className="text-sm font-semibold text-primary">{t('${id}.title')}</h2>
      <Card className="flex flex-col items-center gap-2 p-10 text-center">
        <h3 className="text-base font-semibold text-primary">{t('common.comingSoon')}</h3>
        <p className="max-w-sm text-xs text-secondary">{t('common.comingSoonHint')}</p>
      </Card>
    </div>
  )
}
`
}

function testSource({ id }) {
  return `// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { initI18n } from '../../lib/i18n'
import Page from './page'

beforeAll(() => {
  initI18n('zh-CN')
})

describe('${id} page', () => {
  it('渲染占位页与标题', () => {
    render(<Page />)
    // 约定：测试放 test/（tsconfig 拆分）；src 内测试同样可用 jest-dom（全局 setupFiles 注入），模板只用原生断言
    expect(screen.getByTestId('${id}-page')).not.toBeNull()
    expect(screen.getByRole('heading', { level: 2 }).textContent).not.toBe('')
  })
})
`
}

// ---------------------------------------------------------------------------
// registry.tsx 修改
// ---------------------------------------------------------------------------
/** 识别文件换行风格（git autocrlf 下工作副本可能是 CRLF），插入内容跟随原文件 */
function detectEol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

function mutateRegistry(text, { id }) {
  const eol = detectEol(text)
  const camel = camelCase(id)
  const importAnchor = 'export interface ModuleEntry'
  if (!text.includes(importAnchor)) {
    fail('registry.tsx 结构不符：找不到 export interface ModuleEntry', false)
  }
  // 1) import 插在 ModuleEntry 定义之前（与其他 import 同区）
  const importBlock = [
    `// @gen-module:${id}`,
    `import { manifest as ${camel}Manifest } from './${id}/manifest'`,
    ''
  ].join(eol)
  let next = text.replace(importAnchor, `${importBlock}${importAnchor}`)

  // 2) 数组项插在 moduleRegistry 闭合 ] 之前（锚点：getNavModules 函数）
  const fnIndex = next.indexOf('export function getNavModules')
  if (fnIndex < 0) {
    fail('registry.tsx 结构不符：找不到 getNavModules（moduleRegistry 结束锚点）', false)
  }
  const closeIndex = next.lastIndexOf(']', fnIndex)
  if (closeIndex < 0) {
    fail('registry.tsx 结构不符：moduleRegistry 数组未闭合', false)
  }
  const head = next
    .slice(0, closeIndex)
    .replace(/\s+$/, '')
    .replace(/,$/, '')
  const entry =
    `,${eol}  // @gen-module:${id}${eol}  {${eol}` +
    `    manifest: ${camel}Manifest,${eol}` +
    `    Page: lazy(async () => import('./${id}/page'))${eol}` +
    `  }`
  next = `${head}${entry}${eol}${next.slice(closeIndex)}`
  return next
}

// ---------------------------------------------------------------------------
// locales 修改：recognize 后插入 <id>.title 命名空间；nav 内补侧栏文案
// ---------------------------------------------------------------------------
const NAMESPACE_CLOSE = /^ {4}\},?$/

/** 在 4 空格缩进的顶层命名空间 <name> 的闭合 `},` 之前插入一行（必要时给前一行补逗号） */
function insertIntoNamespace(text, name, line) {
  const eol = detectEol(text)
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => new RegExp(`^ {4}${name}: \\{ ?$`).test(l))
  if (start < 0) return null
  const close = lines.findIndex((l, i) => i > start && NAMESPACE_CLOSE.test(l))
  if (close < 0) return null
  const prev = lines[close - 1].replace(/\s+$/, '')
  if (!prev.endsWith(',')) lines[close - 1] = `${prev},`
  lines.splice(close, 0, line)
  return lines.join(eol)
}

/** 在 4 空格缩进的顶层命名空间 <name> 的闭合 `},` 之后插入多行块 */
function insertAfterNamespace(text, name, blockLines) {
  const eol = detectEol(text)
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => new RegExp(`^ {4}${name}: \\{ ?$`).test(l))
  if (start < 0) return null
  const close = lines.findIndex((l, i) => i > start && NAMESPACE_CLOSE.test(l))
  if (close < 0) return null
  lines.splice(close + 1, 0, ...blockLines)
  return lines.join(eol)
}

function mutateLocale(text, { id, title, label }) {
  if (text.includes(`@gen-module:${id}`) || new RegExp(`^ {4}'?${id}'?: \\{`, 'm').test(text)) {
    fail(`locale 已存在 "${id}" 相关键（${label}），已中止`, false)
  }
  const navLine = `      '${id}': ${tsString(title)},`
  const withNav = insertIntoNamespace(text, 'nav', navLine)
  if (withNav === null) fail(`locale 缺少 nav 命名空间锚点（${label}）`, false)
  const block = [
    `    // @gen-module:${id}`,
    `    '${id}': {`,
    `      title: ${tsString(title)}`,
    `    },`
  ]
  const withNamespace = insertAfterNamespace(withNav, 'recognize', block)
  if (withNamespace === null) fail(`locale 缺少 recognize 命名空间锚点（${label}）`, false)
  return withNamespace
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
function main() {
  const options = parseArgs(process.argv.slice(2))
  const { id } = options
  if (!ID_RE.test(id) || id.length < 2 || id.length > ID_MAX_LENGTH) {
    fail(
      `非法模块 id "${id}"：需匹配 ${ID_RE} 且总长 2–${ID_MAX_LENGTH}（小写字母开头；仅小写字母/数字/连字符，连字符不得结尾或连续）`,
      true
    )
  }
  const titleZh = (options.titleZh ?? id).trim()
  const titleEn = (options.titleEn ?? id).trim()
  if (titleZh === '' || titleEn === '') fail('标题不能为空', true)

  const root = options.dir
    ? resolve(options.dir)
    : join(dirname(fileURLToPath(import.meta.url)), '..')
  const rendererSrc = join(root, 'src', 'renderer', 'src')
  const registryPath = join(rendererSrc, 'modules', 'registry.tsx')
  const localePaths = [
    { path: join(rendererSrc, 'locales', 'zh-CN.ts'), title: titleZh, label: 'zh-CN' },
    { path: join(rendererSrc, 'locales', 'en-US.ts'), title: titleEn, label: 'en-US' }
  ]

  // 目标文件必须齐备，否则给出明确报错（而不是中途写一半）
  const missing = [registryPath, ...localePaths.map((l) => l.path)].filter((p) => !existsSync(p))
  if (missing.length > 0) {
    console.error('gen-module: 缺少目标文件：')
    for (const path of missing) console.error(`  ${path}`)
    fail('确认当前目录或 --dir 指向仓库根目录', false)
  }

  const registryText = readFileSync(registryPath, 'utf8')

  // 重复检测：registry 里的 id / marker，或模块目录已存在
  const existingIds = [...registryText.matchAll(/\bid:\s*'([^']+)'/g)].map((m) => m[1])
  const moduleDir = join(rendererSrc, 'modules', id)
  if (
    existingIds.includes(id) ||
    registryText.includes(`@gen-module:${id}`) ||
    existsSync(moduleDir)
  ) {
    fail(`模块 "${id}" 已存在（modules/${id}/ 或 registry.tsx 已有登记），已中止`, false)
  }

  // order：现有最大值 + 1（不改动既有条目；生成后可按需手动调整）
  const orders = [...registryText.matchAll(/\border:\s*(\d+)/g)].map((m) => Number(m[1]))
  const order = orders.length > 0 ? Math.max(...orders) + 1 : 0

  // 先算完所有文件内容，再落盘（锚点错误不会留下半成品）
  const nextRegistry = mutateRegistry(registryText, { id })
  const nextLocales = localePaths.map((locale) => ({
    ...locale,
    text: mutateLocale(readFileSync(locale.path, 'utf8'), { id, title: locale.title, label: locale.label })
  }))

  mkdirSync(moduleDir, { recursive: true })
  writeFileSync(join(moduleDir, 'manifest.ts'), manifestSource({ id, order }))
  writeFileSync(join(moduleDir, 'page.tsx'), pageSource({ id }))
  writeFileSync(join(moduleDir, 'module.test.tsx'), testSource({ id }))
  writeFileSync(registryPath, nextRegistry)
  for (const locale of nextLocales) writeFileSync(locale.path, locale.text)

  const relative = [
    `src/renderer/src/modules/${id}/manifest.ts`,
    `src/renderer/src/modules/${id}/page.tsx`,
    `src/renderer/src/modules/${id}/module.test.tsx`
  ]
  console.log(`已生成模块 "${id}"（order ${order}）：`)
  for (const path of relative) console.log(`  ${path}`)
  console.log('已更新：modules/registry.tsx（import + lazy 项）、locales/{zh-CN,en-US}.ts（title/nav 文案）')
  console.log('下一步：')
  console.log("  1) 图标：在 modules/manifest.ts 的 IconName 联合与 modules/icons.ts 各加一行（当前占位 'presentation'）")
  console.log('  2) 页面：编辑 page.tsx，npm run dev 调试（侧栏自动出现；需要 Dashboard 卡片时补 descriptionKey 与 dashboard 文案）')
  console.log(`  3) 主进程能力（可选）：src/shared/${id}.ts + src/main/services/${id}.ts + IPC 通道 mod:${id}:<method> + preload 白名单（见 docs/modules-dev.md）`)
  console.log('  4) npm run typecheck && npm test（i18n parity 与 registry 测试必须通过）')
}

main()
