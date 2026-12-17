import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * 模块脚手架脚本测试（Plan 5 T2）：
 * 在临时目录构造最小 registry/locales stub（--dir 注入仓库根），以子进程真实运行
 * scripts/gen-module.mjs，断言生成文件、注册表插入、双语 locale 键与错误路径。
 * 不对生成的模块跑 vitest（模板本身不属于本仓库测试范围）。
 */

const SCRIPT = join(process.cwd(), 'scripts', 'gen-module.mjs')

/** 最小 registry stub：结构锚点与真实 registry.tsx 一致（ModuleEntry / moduleRegistry / getNavModules） */
const REGISTRY_STUB = `import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import type { ModuleManifest } from './manifest'

export interface ModuleEntry {
  manifest: ModuleManifest
  Page: LazyExoticComponent<ComponentType>
}

export const moduleRegistry: ModuleEntry[] = [
  {
    manifest: { id: 'dashboard', order: 0, route: '/', icon: 'house', titleKey: 'nav.dashboard' },
    Page: lazy(async () => import('./dashboard/page'))
  }
]

export function getNavModules(): { id: string; order: number }[] {
  return moduleRegistry.map((m) => ({ id: m.manifest.id, order: m.manifest.order }))
}
`

/** 最小 locales stub：nav / recognize / records 三个命名空间（脚本按 recognize 后插入） */
function localeStub(nav: string, recognize: string, records: string): string {
  return `const locale = {
  translation: {
    nav: {
      dashboard: '${nav}'
    },
    recognize: {
      title: '${recognize}'
    },
    records: {
      title: '${records}'
    }
  }
}

export default locale
`
}

interface RunResult {
  status: number
  stdout: string
  stderr: string
}

function run(root: string, args: string[]): RunResult {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args, '--dir', root], {
      encoding: 'utf8'
    })
    return { status: 0, stdout, stderr: '' }
  } catch (err) {
    const e = err as { status?: number | null; stdout?: string; stderr?: string }
    return { status: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
  }
}

const cleanup: string[] = []

/** 建临时仓库根：src/renderer/src/modules/registry.tsx + locales/{zh-CN,en-US}.ts */
function makeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'aurora-gen-module-'))
  cleanup.push(root)
  mkdirSync(join(root, 'src', 'renderer', 'src', 'modules'), { recursive: true })
  mkdirSync(join(root, 'src', 'renderer', 'src', 'locales'), { recursive: true })
  writeFileSync(join(root, 'src', 'renderer', 'src', 'modules', 'registry.tsx'), REGISTRY_STUB)
  writeFileSync(
    join(root, 'src', 'renderer', 'src', 'locales', 'zh-CN.ts'),
    localeStub('首页', '识别工作台', '识别记录')
  )
  writeFileSync(
    join(root, 'src', 'renderer', 'src', 'locales', 'en-US.ts'),
    localeStub('Home', 'ASR Studio', 'Records')
  )
  return root
}

function read(root: string, ...segments: string[]): string {
  return readFileSync(join(root, 'src', 'renderer', 'src', ...segments), 'utf8')
}

/**
 * 语法 sanity：用 ts.createSourceFile 解析生成文件，返回零 parse diagnostic 的文案列表。
 * parseDiagnostics 是 SourceFile 的运行时字段（TS 公开 d.ts 未声明），故经宽化类型读取。
 */
function parseDiagnostics(fileName: string, source: string, kind: ts.ScriptKind): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind)
  const diagnostics = (file as unknown as { parseDiagnostics: readonly ts.Diagnostic[] })
    .parseDiagnostics
  return diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
}

afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('scripts/gen-module.mjs', () => {
  it('生成 manifest/page/test 并插入 registry 与双语 locale 键', () => {
    const root = makeFixture()
    const result = run(root, ['word-card', '--title-zh', '单词卡片', '--title-en', 'Word Cards'])
    expect(result.status).toBe(0)

    // 三个生成文件
    const moduleDir = join(root, 'src', 'renderer', 'src', 'modules', 'word-card')
    expect(existsSync(join(moduleDir, 'manifest.ts'))).toBe(true)
    expect(existsSync(join(moduleDir, 'page.tsx'))).toBe(true)
    expect(existsSync(join(moduleDir, 'module.test.tsx'))).toBe(true)

    const manifest = readFileSync(join(moduleDir, 'manifest.ts'), 'utf8')
    expect(manifest).toContain("id: 'word-card'")
    expect(manifest).toContain("titleKey: 'nav.word-card'")
    expect(manifest).toContain('order: 1') // stub 最大 order 0 → 1

    // registry：import 在 ModuleEntry 之前；数组内含标记 + lazy 行
    const registry = read(root, 'modules', 'registry.tsx')
    expect(registry).toContain('// @gen-module:word-card')
    expect(registry).toContain("import { manifest as wordCardManifest } from './word-card/manifest'")
    expect(registry).toContain("Page: lazy(async () => import('./word-card/page'))")
    expect(registry.indexOf("from './word-card/manifest'")).toBeLessThan(
      registry.indexOf('export interface ModuleEntry')
    )

    // locale：双语 title 命名空间插入在 recognize 之后、records 之前；nav 文案同步
    const zh = read(root, 'locales', 'zh-CN.ts')
    const en = read(root, 'locales', 'en-US.ts')
    for (const text of [zh, en]) {
      const namespaceAt = text.indexOf("'word-card': {")
      expect(namespaceAt).toBeGreaterThan(text.indexOf('recognize: {'))
      expect(namespaceAt).toBeLessThan(text.indexOf('records: {'))
    }
    expect(zh).toContain("title: '单词卡片'")
    expect(en).toContain("title: 'Word Cards'")
    expect(zh).toContain("'word-card': '单词卡片',") // nav 侧栏文案
    expect(en).toContain("'word-card': 'Word Cards',")
    // nav 内原最后一项原本无尾逗号，插入后必须补上（否则 locale 文件语法错误）
    expect(zh).toContain("dashboard: '首页',")
    expect(en).toContain("dashboard: 'Home',")

    // 语法 sanity：插入后的 registry 与 locale stub 必须零 parse diagnostic
    expect(parseDiagnostics('registry.tsx', registry, ts.ScriptKind.TSX)).toEqual([])
    expect(parseDiagnostics('zh-CN.ts', zh, ts.ScriptKind.TS)).toEqual([])

    // 控制台给出 next steps
    expect(result.stdout).toContain('下一步')
  })

  it('幂等：第二次运行报「已存在」且不重复插入', () => {
    const root = makeFixture()
    expect(run(root, ['kw-card', '--title-zh', '关键词']).status).toBe(0)

    const second = run(root, ['kw-card', '--title-zh', '关键词'])
    expect(second.status).not.toBe(0)
    expect(second.stderr).toContain('已存在')

    const registry = read(root, 'modules', 'registry.tsx')
    const markers = registry.match(/@gen-module:kw-card/g) ?? []
    expect(markers).toHaveLength(2) // import 行 + 数组项各一处，不因二次运行增加
    const zh = read(root, 'locales', 'zh-CN.ts')
    expect((zh.match(/'kw-card': \{/g) ?? []).length).toBe(1)
  })

  it('非法 id 报错并给出用法', () => {
    const root = makeFixture()
    for (const bad of ['WordCard', 'word_card', 'x']) {
      const result = run(root, [bad])
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('非法模块 id')
      expect(result.stderr).toContain('用法')
    }
    expect(existsSync(join(root, 'src', 'renderer', 'src', 'modules', 'WordCard'))).toBe(false)
  })

  it('id 以连字符结尾或含连续连字符时报错且不写任何文件', () => {
    const root = makeFixture()
    const before = {
      registry: read(root, 'modules', 'registry.tsx'),
      zh: read(root, 'locales', 'zh-CN.ts'),
      en: read(root, 'locales', 'en-US.ts')
    }
    for (const bad of ['trailing-', 'double--hyphen']) {
      const result = run(root, [bad])
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('非法模块 id')
      expect(existsSync(join(root, 'src', 'renderer', 'src', 'modules', bad))).toBe(false)
    }
    // 目录保持原样：registry 与两个 locale 均未被写入
    expect(read(root, 'modules', 'registry.tsx')).toBe(before.registry)
    expect(read(root, 'locales', 'zh-CN.ts')).toBe(before.zh)
    expect(read(root, 'locales', 'en-US.ts')).toBe(before.en)
  })

  it('目标文件缺失时给出明确报错', () => {
    const root = mkdtempSync(join(tmpdir(), 'aurora-gen-module-empty-'))
    cleanup.push(root)
    const result = run(root, ['wordcard'])
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('缺少目标文件')
    expect(result.stderr).toContain('registry.tsx')
  })

  it('标题缺省回退为 id', () => {
    const root = makeFixture()
    expect(run(root, ['wordcard']).status).toBe(0)
    expect(read(root, 'locales', 'zh-CN.ts')).toContain("title: 'wordcard'")
    expect(read(root, 'locales', 'en-US.ts')).toContain("title: 'wordcard'")
  })
})
