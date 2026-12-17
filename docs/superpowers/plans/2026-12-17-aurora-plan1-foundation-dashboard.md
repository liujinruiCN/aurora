# Aurora 计划 1：基础工程 + 设计系统 + Dashboard 外壳

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个可运行、可测试的 Electron 应用骨架：暗/亮双主题设计系统（Linear 极光风）、中英双语、类型化 IPC、模块注册表，以及完整的 Dashboard 首页（含迷你热力图与星罐占位）。

**Architecture:** electron-vite 三进程结构（main/preload/renderer），`src/shared` 存放共享类型与 IPC 契约（未来 Android 复用的边界）；渲染层 React + Tailwind v4（令牌走 CSS 变量三层）+ zustand；模块以 manifest + lazy page 注册；设置经原子写 JSON 持久化。

**Tech Stack:** Electron（latest stable）、electron-vite、React 18、TypeScript（strict）、Tailwind CSS v4 + @tailwindcss/vite、Radix Tooltip、Framer Motion、zustand、react-router-dom（MemoryRouter）、i18next + react-i18next、@phosphor-icons/react、@fontsource/inter、@fontsource/plus-jakarta-sans、vitest + @testing-library/react、Playwright（_electron 冒烟）。

**Spec:** `docs/superpowers/specs/2026-12-17-aurora-design.md`

## Global Constraints

- 平台：Windows x64 优先；`userData/aurora/` 为数据根。
- 安全：contextIsolation 开、nodeIntegration 关；渲染层仅经 `window.aurora` 访问主进程；生产环境注入 CSP；spawn 一律参数数组。
- TypeScript strict；不引入 SQLite；不使用云端 API。
- i18n：zh-CN 默认、en-US 对等（键完全一致）；颜色/圆角/字体只允许来自设计令牌（tasks 中给出）。
- 动效 ≤240ms，尊重 `prefers-reduced-motion`。
- 品牌：应用名 Aurora（极光）；主色 violet→indigo 渐变；暗色默认。
- 提交粒度：每个 Task 最后一次提交，Conventional Commits（feat:/test:/chore:）。
- 本计划只覆盖 M0+M1；M2–M9 由后续计划 2–5 覆盖（见文末拆分）。

---

## 文件结构总览（本计划结束时）

```
package.json / electron.vite.config.ts / vitest.config.ts / playwright.config.ts
tsconfig.json / tsconfig.base.json / tsconfig.node.json / tsconfig.web.json
.gitignore
resources/bin/README.md            # 二进制占位说明（Plan 2 放入 ffmpeg 等）
test/setup.ts
src/shared/settings.ts             # AppSettings 类型、默认值、deepMerge
src/shared/ipc.ts                  # 通道常量 + ApiSurface 类型
src/main/index.ts                  # 应用引导、窗口、CSP、单实例
src/main/services/settings.ts      # 原子写设置服务
src/main/ipc.ts                    # bindSettings/bindApp 注册
src/preload/index.ts               # contextBridge → window.aurora
src/preload/index.d.ts             # window.aurora 类型
src/renderer/index.html
src/renderer/src/main.tsx / App.tsx
src/renderer/src/styles/tokens.css / global.css
src/renderer/src/lib/{cn.ts,theme.ts,time.ts,heatmap.ts,i18n.ts}
src/renderer/src/locales/{zh-CN.ts,en-US.ts}
src/renderer/src/state/app.ts      # zustand 设置状态
src/renderer/src/components/ui/{button.tsx,card.tsx,badge.tsx,tooltip.tsx}
src/renderer/src/layout/{sidebar.tsx,topbar.tsx,app-shell.tsx}
src/renderer/src/modules/manifest.ts
src/renderer/src/modules/registry.tsx
src/renderer/src/modules/placeholders/page.tsx
src/renderer/src/modules/dashboard/page.tsx
src/renderer/src/modules/dashboard/components/{hero.tsx,stat-card.tsx,module-grid.tsx,recent-list.tsx,mini-calendar.tsx,star-jar.tsx}
src/renderer/src/app/router.tsx
e2e/smoke.spec.ts
```

---

### Task 1: 仓库初始化与 electron-vite 骨架可启动

**Files:**
- Create: `.gitignore`、`package.json`、`electron.vite.config.ts`、`tsconfig.base.json`、`tsconfig.node.json`、`tsconfig.web.json`、`tsconfig.json`、`src/main/index.ts`、`src/preload/index.ts`、`src/renderer/index.html`、`src/renderer/src/main.tsx`、`src/renderer/src/App.tsx`、`resources/bin/README.md`

**Interfaces:**
- Produces: `out/main/index.js`、`out/preload/index.js`、`out/renderer/index.html`；`window.aurora`（本 Task 暂为空对象，Task 5 填充）。

- [ ] **Step 1: 初始化 git 与 .gitignore**

```bash
cd /d/QoderProject/2026-12-17/46d0558a
git init
```

`.gitignore`：
```gitignore
node_modules/
out/
dist/
logs/
*.log
_refs/
test-results/
playwright-report/
```

- [ ] **Step 2: 创建 package.json 并安装依赖**

`package.json`：
```json
{
  "name": "aurora",
  "version": "0.1.0",
  "private": true,
  "main": "out/main/index.js",
  "scripts": {
    "dev": "electron-vite dev",
    "build": "electron-vite build",
    "typecheck": "tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json",
    "test": "vitest run",
    "test:e2e": "npm run build && playwright test"
  }
}
```

```bash
npm i -D electron electron-vite vite @vitejs/plugin-react typescript @types/node tailwindcss @tailwindcss/vite vitest @testing-library/react @testing-library/jest-dom @testing-library/user-event jsdom @playwright/test
npm i react react-dom react-router-dom zustand i18next react-i18next @phosphor-icons/react class-variance-authority clsx tailwind-merge framer-motion @radix-ui/react-tooltip @fontsource/inter @fontsource/plus-jakarta-sans
```

注：不设 `"type":"module"`，main/preload 由 electron-vite 编译为 CJS；版本以 package-lock 为准并提交。

- [ ] **Step 3: 写构建与 TS 配置（完整内容）**

`electron.vite.config.ts`：
```ts
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'node:path'

const shared = resolve(__dirname, 'src/shared')

export default defineConfig({
  main: { resolve: { alias: { '@shared': shared } } },
  preload: { resolve: { alias: { '@shared': shared } } },
  renderer: {
    resolve: {
      alias: {
        '@shared': shared,
        '@renderer': resolve(__dirname, 'src/renderer/src')
      }
    },
    plugins: [react(), tailwindcss()]
  }
})
```

`tsconfig.base.json`：
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "esModuleInterop": true,
    "isolatedModules": true,
    "noEmit": true,
    "baseUrl": ".",
    "paths": {
      "@shared/*": ["src/shared/*"],
      "@renderer/*": ["src/renderer/src/*"]
    }
  }
}
```

`tsconfig.node.json`：
```json
{
  "extends": "./tsconfig.base.json",
  "compilerOptions": { "lib": ["ES2023"], "types": ["node"] },
  "include": ["electron.vite.config.ts", "vitest.config.ts", "playwright.config.ts", "src/main/**/*", "src/preload/**/*", "src/shared/**/*", "e2e/**/*"]
}
```

`tsconfig.web.json`：
```json
{
  "extends": "./tsconfig.base.json",
  "compilerOptions": { "lib": ["ES2023", "DOM", "DOM.Iterable"], "jsx": "react-jsx", "types": ["vite/client"] },
  "include": ["src/renderer/src/**/*", "src/shared/**/*", "src/preload/index.d.ts", "test/**/*"]
}
```

`tsconfig.json`：`{ "extends": "./tsconfig.web.json" }`（供编辑器默认上下文）。

- [ ] **Step 4: 主进程引导（完整内容）**

`src/main/index.ts`：
```ts
import { app, BrowserWindow, session } from 'electron'
import { join } from 'node:path'

const isDev = !!process.env['ELECTRON_RENDERER_URL']

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    backgroundColor: '#0B0C12',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0B0C12', symbolColor: '#E7E9EE', height: 40 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  win.once('ready-to-show', () => win.show())
  if (isDev) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'] as string)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.whenReady().then(() => {
    if (!isDev) {
      session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
        cb({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'"
            ]
          }
        })
      })
    }
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
```

`src/preload/index.ts`（占位，Task 5 扩展）：
```ts
import { contextBridge } from 'electron'
contextBridge.exposeInMainWorld('aurora', {})
```

- [ ] **Step 5: 渲染层最小入口**

`src/renderer/index.html`：
```html
<!doctype html>
<html lang="zh-CN" data-theme="dark">
  <head>
    <meta charset="UTF-8" />
    <title>Aurora</title>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`src/renderer/src/main.tsx`：
```tsx
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
```

`src/renderer/src/App.tsx`：
```tsx
export function App(): React.JSX.Element {
  return <div style={{ color: 'white', padding: 40 }}>Aurora</div>
}
```

- [ ] **Step 6: 创建二进制占位说明**

`resources/bin/README.md`：一行说明——`ffmpeg.exe / ffprobe.exe / whisper-cli.exe 由 Plan 2 放入；打包时经 extraResources 分发。`

- [ ] **Step 7: 验证**

Run: `npm run typecheck && npm run build`
Expected: 两条命令均 0 退出，`out/main/index.js`、`out/preload/index.js`、`out/renderer/index.html` 存在。
Run: `npm run dev`，看到深色窗口、标题栏融合、页面显示 Aurora 后关闭。

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "chore: scaffold electron-vite app skeleton"
```

---

### Task 2: 设计令牌、字体与极光背景

**Files:**
- Create: `src/renderer/src/styles/tokens.css`、`src/renderer/src/styles/global.css`
- Modify: `src/renderer/src/main.tsx`（引入字体与样式）

**Interfaces:**
- Produces: CSS 变量 `--bg-app / --bg-surface-1 / --bg-surface-2 / --border-subtle / --border-strong / --text-primary / --text-secondary / --accent / --accent-2 / --accent-gradient / --radius-lg / --radius-xl / --glow-radius`；`data-theme="dark"|"light"` 切换；Tailwind v4 `@theme inline` 映射为 `bg-app`、`text-primary` 等工具类。

- [ ] **Step 1: 写 tokens.css（暗/亮两套完整令牌）**

`src/renderer/src/styles/tokens.css`：
```css
:root,
[data-theme='dark'] {
  --bg-app: #0b0c12;
  --bg-surface-1: rgba(21, 23, 34, 0.72);
  --bg-surface-2: rgba(30, 33, 48, 0.6);
  --bg-elevated: rgba(38, 41, 60, 0.66);
  --border-subtle: rgba(255, 255, 255, 0.08);
  --border-strong: rgba(255, 255, 255, 0.16);
  --text-primary: #e7e9ee;
  --text-secondary: #9aa0b2;
  --text-faint: #5d6373;
  --accent: #8b5cf6;
  --accent-2: #6366f1;
  --accent-gradient: linear-gradient(135deg, #8b5cf6 0%, #6366f1 55%, #4f46e5 100%);
  --positive: #34d399;
  --warning: #fbbf24;
  --danger: #f87171;
  --heat-0: rgba(255, 255, 255, 0.06);
  --heat-1: rgba(139, 92, 246, 0.28);
  --heat-2: rgba(139, 92, 246, 0.48);
  --heat-3: rgba(139, 92, 246, 0.7);
  --heat-4: #a78bfa;
  --aurora-1: rgba(139, 92, 246, 0.16);
  --aurora-2: rgba(56, 189, 248, 0.1);
  --aurora-3: rgba(244, 114, 182, 0.08);
  --shadow-card: 0 8px 32px rgba(0, 0, 0, 0.35);
  --radius-md: 10px;
  --radius-lg: 14px;
  --radius-xl: 20px;
}

[data-theme='light'] {
  --bg-app: #f4f5fa;
  --bg-surface-1: rgba(255, 255, 255, 0.82);
  --bg-surface-2: rgba(240, 241, 248, 0.9);
  --bg-elevated: rgba(255, 255, 255, 0.94);
  --border-subtle: rgba(15, 18, 35, 0.08);
  --border-strong: rgba(15, 18, 35, 0.16);
  --text-primary: #14161f;
  --text-secondary: #565c6e;
  --text-faint: #8a90a3;
  --accent: #7c3aed;
  --accent-2: #4f46e5;
  --accent-gradient: linear-gradient(135deg, #7c3aed 0%, #4f46e5 100%);
  --positive: #059669;
  --warning: #d97706;
  --danger: #dc2626;
  --heat-0: rgba(15, 18, 35, 0.06);
  --heat-1: rgba(124, 58, 237, 0.2);
  --heat-2: rgba(124, 58, 237, 0.42);
  --heat-3: rgba(124, 58, 237, 0.66);
  --heat-4: #7c3aed;
  --aurora-1: rgba(124, 58, 237, 0.1);
  --aurora-2: rgba(14, 165, 233, 0.08);
  --aurora-3: rgba(236, 72, 153, 0.06);
  --shadow-card: 0 8px 28px rgba(20, 22, 31, 0.1);
}
```

- [ ] **Step 2: 写 global.css（Tailwind v4 接入 + 极光背景 + 基础排版）**

`src/renderer/src/styles/global.css`：
```css
@import 'tailwindcss';
@import './tokens.css';

@theme inline {
  --color-app: var(--bg-app);
  --color-surface-1: var(--bg-surface-1);
  --color-surface-2: var(--bg-surface-2);
  --color-elevated: var(--bg-elevated);
  --color-line: var(--border-subtle);
  --color-line-strong: var(--border-strong);
  --color-primary: var(--text-primary);
  --color-secondary: var(--text-secondary);
  --color-faint: var(--text-faint);
  --color-accent: var(--accent);
  --color-accent-2: var(--accent-2);
  --radius-card: var(--radius-lg);
  --font-sans: 'Inter', 'Plus Jakarta Sans', system-ui, 'Microsoft YaHei', sans-serif;
}

html,
body,
#root {
  height: 100%;
}

body {
  background-color: var(--bg-app);
  color: var(--text-primary);
  font-family: var(--font-sans);
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

/* 极光背景：三层径向光带，低速漂移 */
.aurora-backdrop {
  position: fixed;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
}
.aurora-backdrop::before,
.aurora-backdrop::after {
  content: '';
  position: absolute;
  width: 60vw;
  height: 60vw;
  border-radius: 9999px;
  filter: blur(120px);
}
.aurora-backdrop::before {
  top: -20vw;
  right: -10vw;
  background: var(--aurora-1);
  animation: aurora-drift-a 42s ease-in-out infinite alternate;
}
.aurora-backdrop::after {
  bottom: -25vw;
  left: -10vw;
  background: var(--aurora-2);
  animation: aurora-drift-b 55s ease-in-out infinite alternate;
}
@keyframes aurora-drift-a {
  from { transform: translate3d(0, 0, 0) scale(1); }
  to { transform: translate3d(-6vw, 4vw, 0) scale(1.15); }
}
@keyframes aurora-drift-b {
  from { transform: translate3d(0, 0, 0) scale(1.1); }
  to { transform: translate3d(5vw, -3vw, 0) scale(1); }
}

::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 8px; }
::selection { background: rgba(139, 92, 246, 0.4); }

@media (prefers-reduced-motion: reduce) {
  .aurora-backdrop::before,
  .aurora-backdrop::after {
    animation: none;
  }
  * {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
  }
}
```

- [ ] **Step 3: main.tsx 引入字体与样式**

`src/renderer/src/main.tsx` 顶部增加：
```tsx
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/inter/700.css'
import '@fontsource/plus-jakarta-sans/500.css'
import '@fontsource/plus-jakarta-sans/600.css'
import '@fontsource/plus-jakarta-sans/700.css'
import './styles/global.css'
```

- [ ] **Step 4: 验证**

Run: `npm run dev` — 窗口呈暗色、字体为 Inter、可见极光光晕；切换系统 `prefers-reduced-motion` 非必需（代码已兜底）。
Run: `npm run typecheck && npm run build` — 通过。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: add design tokens, fonts and aurora backdrop"
```

---

### Task 3: 共享类型与 deepMerge（TDD）

**Files:**
- Create: `src/shared/settings.ts`、`test/settings.test.ts`、`vitest.config.ts`、`test/setup.ts`

**Interfaces:**
- Produces:
  - `type ThemePref = 'dark' | 'light' | 'system'`
  - `type Language = 'zh-CN' | 'en-US'`
  - `interface AppSettings { theme: ThemePref; language: Language; storage: { modelsDir: string | null; cacheDir: string | null; exportsDir: string | null } }`
  - `const DEFAULT_SETTINGS: AppSettings`
  - `type DeepPartial<T>`、`deepMerge<T>(base: T, patch: DeepPartial<T>): T`
  - `isPlainObject(v: unknown): v is Record<string, unknown>`

- [ ] **Step 1: 写失败测试**

`test/settings.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, deepMerge, isPlainObject } from '../src/shared/settings'

describe('deepMerge', () => {
  it('覆盖标量并保留未触及键', () => {
    const out = deepMerge(DEFAULT_SETTINGS, { theme: 'light' })
    expect(out.theme).toBe('light')
    expect(out.language).toBe(DEFAULT_SETTINGS.language)
  })
  it('递归合并嵌套对象', () => {
    const out = deepMerge(DEFAULT_SETTINGS, { storage: { modelsDir: 'D:/models' } })
    expect(out.storage.modelsDir).toBe('D:/models')
    expect(out.storage.cacheDir).toBeNull()
  })
  it('不修改原对象', () => {
    const base = deepMerge(DEFAULT_SETTINGS, {})
    deepMerge(base, { theme: 'light' })
    expect(base.theme).toBe('dark')
  })
})

describe('isPlainObject', () => {
  it('区分对象与数组/null', () => {
    expect(isPlainObject({})).toBe(true)
    expect(isPlainObject([])).toBe(false)
    expect(isPlainObject(null)).toBe(false)
    expect(isPlainObject('x')).toBe(false)
  })
})
```

`vitest.config.ts`：
```ts
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@renderer': resolve(__dirname, 'src/renderer/src'),
      '@shared': resolve(__dirname, 'src/shared')
    }
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts']
  }
})
```

`test/setup.ts`：
```ts
import '@testing-library/jest-dom/vitest'
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/settings.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现**

`src/shared/settings.ts`：
```ts
export type ThemePref = 'dark' | 'light' | 'system'
export type Language = 'zh-CN' | 'en-US'

export interface AppSettings {
  theme: ThemePref
  language: Language
  storage: {
    modelsDir: string | null
    cacheDir: string | null
    exportsDir: string | null
  }
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  language: 'zh-CN',
  storage: { modelsDir: null, cacheDir: null, exportsDir: null }
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Record<string, unknown> ? DeepPartial<T[K]> : T[K]
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function deepMerge<T>(base: T, patch: DeepPartial<T>): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return (patch === undefined ? base : (patch as T))
  }
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue
    const prev = out[k]
    out[k] = isPlainObject(prev) && isPlainObject(v) ? deepMerge(prev, v) : v
  }
  return out as T
}
```

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run test/settings.test.ts`
Expected: PASS（4 个用例）。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: add shared settings types and deepMerge with tests"
```

---

### Task 4: SettingsService 原子写（TDD）

**Files:**
- Create: `src/main/services/settings.ts`、`test/settings-service.test.ts`

**Interfaces:**
- Consumes: `AppSettings`、`DEFAULT_SETTINGS`、`deepMerge`（Task 3）。
- Produces: `createSettingsService(baseDir: string): { get(): Promise<AppSettings>; patch(p: DeepPartial<AppSettings>): Promise<AppSettings> }`；文件 `settings.json` 原子写（tmp+rename），损坏 JSON 回退默认。

- [ ] **Step 1: 写失败测试**

`test/settings-service.test.ts`：
```ts
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSettingsService } from '../src/main/services/settings'
import { DEFAULT_SETTINGS } from '../src/shared/settings'

let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'aurora-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('SettingsService', () => {
  it('无文件时返回默认值', async () => {
    const svc = createSettingsService(dir)
    expect(await svc.get()).toEqual(DEFAULT_SETTINGS)
  })
  it('patch 后落盘并可被新实例读取', async () => {
    const svc = createSettingsService(dir)
    await svc.patch({ theme: 'light' })
    const raw = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
    expect(raw.theme).toBe('light')
    expect(raw.language).toBe('zh-CN')
    const svc2 = createSettingsService(dir)
    expect((await svc2.get()).theme).toBe('light')
  })
  it('损坏 JSON 回退默认且不抛错', async () => {
    await writeFile(join(dir, 'settings.json'), '{oops', 'utf8')
    const svc = createSettingsService(dir)
    expect((await svc.get()).theme).toBe('dark')
  })
  it('嵌套 patch 只改目标字段', async () => {
    const svc = createSettingsService(dir)
    const out = await svc.patch({ storage: { exportsDir: 'D:/exports' } })
    expect(out.storage.exportsDir).toBe('D:/exports')
    expect(out.storage.modelsDir).toBeNull()
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/settings-service.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现**

`src/main/services/settings.ts`：
```ts
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DEFAULT_SETTINGS,
  deepMerge,
  type AppSettings,
  type DeepPartial
} from '@shared/settings'

export interface SettingsService {
  get(): Promise<AppSettings>
  patch(partial: DeepPartial<AppSettings>): Promise<AppSettings>
}

export function createSettingsService(baseDir: string): SettingsService {
  const file = join(baseDir, 'settings.json')
  let cache: AppSettings | null = null

  async function get(): Promise<AppSettings> {
    if (cache) return cache
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as DeepPartial<AppSettings>
      cache = deepMerge(DEFAULT_SETTINGS, parsed)
    } catch {
      cache = structuredClone(DEFAULT_SETTINGS)
    }
    return cache
  }

  async function patch(partial: DeepPartial<AppSettings>): Promise<AppSettings> {
    const next = deepMerge(await get(), partial)
    await mkdir(baseDir, { recursive: true })
    const tmp = `${file}.tmp`
    await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
    await rename(tmp, file)
    cache = next
    return next
  }

  return { get, patch }
}
```

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run test/settings-service.test.ts`
Expected: PASS（4 个用例）。如主进程测试报别名解析错误，确认 vitest.config.ts 的 `@shared` alias 生效。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: add atomic settings service with tests"
```

---

### Task 5: IPC 契约、主进程注册与 preload 桥

**Files:**
- Create: `src/shared/ipc.ts`、`src/main/ipc.ts`、`src/preload/index.d.ts`、`test/ipc-bind.test.ts`
- Modify: `src/main/index.ts`（whenReady 内注册）、`src/preload/index.ts`（暴露完整 API）

**Interfaces:**
- Produces:
  - 通道常量：`IPC.settingsGet = 'settings:get'`、`IPC.settingsPatch = 'settings:patch'`、`IPC.appInfo = 'app:info'`
  - `interface AppInfo { name: string; version: string; platform: NodeJS.Platform; isDev: boolean }`
  - `bindSettings(ipc: IpcHandleLike, svc: SettingsService): void`（`IpcHandleLike = { handle(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown): void }`，便于测试）
  - `window.aurora = { settings: { get, patch }, app: { info } }`

- [ ] **Step 1: 写失败测试**

`test/ipc-bind.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { bindSettings } from '../src/main/ipc'
import { createSettingsService } from '../src/main/services/settings'
import { IPC } from '../src/shared/ipc'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fakeIpc() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    handle(channel: string, fn: (...args: unknown[]) => unknown) { handlers.set(channel, fn) },
    invoke(channel: string, ...args: unknown[]) {
      const h = handlers.get(channel)
      if (!h) throw new Error(`no handler for ${channel}`)
      return h({}, ...args)
    }
  }
}

describe('bindSettings', () => {
  it('注册 get/patch 并经 ipc 往返', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aurora-ipc-'))
    try {
      const ipc = fakeIpc()
      bindSettings(ipc, createSettingsService(dir))
      const init = (await ipc.invoke(IPC.settingsGet)) as { theme: string }
      expect(init.theme).toBe('dark')
      const patched = (await ipc.invoke(IPC.settingsPatch, { theme: 'light' })) as { theme: string }
      expect(patched.theme).toBe('light')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/ipc-bind.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现共享契约与主进程注册**

`src/shared/ipc.ts`：
```ts
import type { AppSettings, DeepPartial } from './settings'

export const IPC = {
  settingsGet: 'settings:get',
  settingsPatch: 'settings:patch',
  appInfo: 'app:info'
} as const

export interface AppInfo {
  name: string
  version: string
  platform: NodeJS.Platform
  isDev: boolean
}

export interface AuroraApi {
  settings: {
    get(): Promise<AppSettings>
    patch(partial: DeepPartial<AppSettings>): Promise<AppSettings>
  }
  app: {
    info(): Promise<AppInfo>
  }
}
```

`src/main/ipc.ts`：
```ts
import type { AppInfo } from '@shared/ipc'
import { IPC } from '@shared/ipc'
import type { SettingsService } from './services/settings'

export type IpcHandleLike = {
  handle(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown): void
}

export function bindSettings(ipc: IpcHandleLike, svc: SettingsService): void {
  ipc.handle(IPC.settingsGet, () => svc.get())
  ipc.handle(IPC.settingsPatch, (_e, partial) => svc.patch(partial as never))
}

export function bindApp(ipc: IpcHandleLike, info: AppInfo): void {
  ipc.handle(IPC.appInfo, () => info)
}
```

- [ ] **Step 4: 接入主进程与 preload**

`src/main/index.ts` 修改——新增导入并在 `app.whenReady().then(() => {` 后第一行注册：
```ts
import { ipcMain, app as electronApp } from 'electron'
import { join as joinPath } from 'node:path'
import { bindApp, bindSettings } from './ipc'
import { createSettingsService } from './services/settings'

// whenReady 回调内：
const settings = createSettingsService(joinPath(electronApp.getPath('userData'), 'aurora'))
bindSettings(ipcMain, settings)
bindApp(ipcMain, {
  name: 'Aurora',
  version: electronApp.getVersion(),
  platform: process.platform,
  isDev
})
```

`src/preload/index.ts`（整体替换）：
```ts
import { contextBridge, ipcRenderer } from 'electron'
import type { AuroraApi } from '@shared/ipc'

const api: AuroraApi = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    patch: (partial) => ipcRenderer.invoke('settings:patch', partial)
  },
  app: {
    info: () => ipcRenderer.invoke('app:info')
  }
}

contextBridge.exposeInMainWorld('aurora', api)
```

`src/preload/index.d.ts`：
```ts
import type { AuroraApi } from '../shared/ipc'

declare global {
  interface Window {
    aurora: AuroraApi
  }
}

export {}
```

- [ ] **Step 5: 验证**

Run: `npx vitest run test/ipc-bind.test.ts && npm run typecheck`
Expected: PASS 且类型检查通过。

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: add typed ipc contract and preload bridge"
```

---

### Task 6: i18n 基建与双语词条（键一致性测试）

**Files:**
- Create: `src/renderer/src/lib/i18n.ts`、`src/renderer/src/locales/zh-CN.ts`、`src/renderer/src/locales/en-US.ts`、`test/i18n-parity.test.ts`

**Interfaces:**
- Produces: `initI18n(language?: Language): i18n`；资源命名空间键：`nav.*`、`common.*`、`dashboard.*`、`settings.*`（下方全量给出）。

- [ ] **Step 1: 写失败测试（键一致性）**

`test/i18n-parity.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import zh from '../src/renderer/src/locales/zh-CN'
import en from '../src/renderer/src/locales/en-US'

function keys(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) => {
    const p = prefix ? `${prefix}.${k}` : k
    return typeof v === 'object' && v !== null ? keys(v as Record<string, unknown>, p) : [p]
  })
}

describe('locale parity', () => {
  it('zh-CN 与 en-US 键集合完全一致', () => {
    expect(keys(zh).sort()).toEqual(keys(en).sort())
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/i18n-parity.test.ts`
Expected: FAIL（文件不存在）。

- [ ] **Step 3: 写双语词条（全量）**

`src/renderer/src/locales/zh-CN.ts`：
```ts
const zhCN = {
  translation: {
    common: {
      appName: 'Aurora',
      comingSoon: '建设中',
      comingSoonHint: '该模块将在后续里程碑解锁，先去看看其他功能吧。',
      switchTheme: '切换主题',
      switchLanguage: '切换语言',
      themeDark: '暗色',
      themeLight: '亮色',
      themeSystem: '跟随系统'
    },
    nav: {
      dashboard: '首页',
      teleprompter: '提词器',
      recognize: '识别工作台',
      records: '识别记录',
      calendar: '学习日历',
      toolbox: '媒体工具箱',
      settings: '设置'
    },
    dashboard: {
      greetingMorning: '早上好',
      greetingAfternoon: '下午好',
      greetingEvening: '晚上好',
      greetingNight: '夜深了',
      subtitle: '保持节奏，把每一次练习都变成实力。',
      statTotal: '累计识别',
      statStreak: '连续练习',
      statPoints: '学习积分',
      statUnitTimes: '次',
      statUnitDays: '天',
      statUnitPoints: '分',
      sectionModules: '功能模块',
      sectionWeek: '本周任务',
      sectionRecent: '最近活动',
      sectionStarJar: '星星罐',
      recentEmpty: '还没有练习记录，去识别一段音频开始吧。',
      weekEmpty: '本周还没有抽题，去「本周任务」抽一抽。',
      starJarHint: '每完成一次识别或练习，就会有一颗折纸星落进罐子。',
      cardTeleprompter: '跟随音频卡拉 OK 式跟读',
      cardRecognize: '本地 STT / OCR 一键转写',
      cardCalendar: '活跃热力与积分趋势',
      cardToolbox: '转码 / 提取音轨 / 裁剪'
    },
    settings: {
      title: '设置',
      appearance: '外观',
      language: '语言',
      storage: '存储位置',
      models: '模型管理',
      logs: '日志'
    }
  }
}

export default zhCN
```

`src/renderer/src/locales/en-US.ts`：
```ts
const enUS = {
  translation: {
    common: {
      appName: 'Aurora',
      comingSoon: 'Coming soon',
      comingSoonHint: 'This module unlocks in a later milestone — explore the others meanwhile.',
      switchTheme: 'Toggle theme',
      switchLanguage: 'Switch language',
      themeDark: 'Dark',
      themeLight: 'Light',
      themeSystem: 'System'
    },
    nav: {
      dashboard: 'Home',
      teleprompter: 'Teleprompter',
      recognize: 'ASR Studio',
      records: 'Records',
      calendar: 'Study Calendar',
      toolbox: 'Media Toolbox',
      settings: 'Settings'
    },
    dashboard: {
      greetingMorning: 'Good morning',
      greetingAfternoon: 'Good afternoon',
      greetingEvening: 'Good evening',
      greetingNight: 'Burning the night oil',
      subtitle: 'Keep the rhythm — every session compounds.',
      statTotal: 'Total transcriptions',
      statStreak: 'Practice streak',
      statPoints: 'Study points',
      statUnitTimes: 'times',
      statUnitDays: 'days',
      statUnitPoints: 'pts',
      sectionModules: 'Modules',
      sectionWeek: 'This week',
      sectionRecent: 'Recent activity',
      sectionStarJar: 'Star jar',
      recentEmpty: 'No sessions yet — transcribe an audio file to begin.',
      weekEmpty: 'Nothing drawn for this week yet.',
      starJarHint: 'Each transcription or practice drops an origami star into the jar.',
      cardTeleprompter: 'Karaoke-style read-along with your audio',
      cardRecognize: 'Local STT / OCR transcription',
      cardCalendar: 'Activity heatmap and points trend',
      cardToolbox: 'Convert / extract audio / trim'
    },
    settings: {
      title: 'Settings',
      appearance: 'Appearance',
      language: 'Language',
      storage: 'Storage',
      models: 'Models',
      logs: 'Logs'
    }
  }
}

export default enUS
```

- [ ] **Step 4: i18n 初始化**

`src/renderer/src/lib/i18n.ts`：
```ts
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import type { Language } from '@shared/settings'
import zhCN from '../locales/zh-CN'
import enUS from '../locales/en-US'

export function initI18n(language: Language = 'zh-CN'): typeof i18n {
  if (!i18n.isInitialized) {
    void i18n.use(initReactI18next).init({
      resources: { 'zh-CN': zhCN, 'en-US': enUS },
      lng: language,
      fallbackLng: 'zh-CN',
      interpolation: { escapeValue: false }
    })
  } else {
    void i18n.changeLanguage(language)
  }
  return i18n
}
```

- [ ] **Step 5: 运行确认通过**

Run: `npx vitest run test/i18n-parity.test.ts`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: add i18n foundation with zh/en parity test"
```

---

### Task 7: 主题解析与应用状态（zustand + 持久化）

**Files:**
- Create: `src/renderer/src/lib/theme.ts`、`src/renderer/src/state/app.ts`、`test/theme.test.ts`、`test/app-store.test.ts`

**Interfaces:**
- Consumes: `window.aurora.settings`（Task 5）、`initI18n`（Task 6）。
- Produces:
  - `resolveTheme(pref: ThemePref, systemPrefersDark: boolean): 'dark' | 'light'`
  - `applyTheme(mode: 'dark' | 'light'): void`（写 `document.documentElement.dataset.theme`）
  - zustand store `useAppStore`：`{ settings: AppSettings | null; hydrated: boolean; hydrate(): Promise<void>; setTheme(p: ThemePref): Promise<void>; setLanguage(l: Language): Promise<void> }`

- [ ] **Step 1: 写失败测试**

`test/theme.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { resolveTheme } from '../src/renderer/src/lib/theme'

describe('resolveTheme', () => {
  it('显式偏好直接返回', () => {
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('light', true)).toBe('light')
  })
  it('system 跟随系统', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })
})
```

`test/app-store.test.ts`：
```ts
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/shared/settings'

describe('useAppStore', () => {
  beforeEach(() => {
    vi.resetModules()
    const settings = { ...structuredClone(DEFAULT_SETTINGS) }
    ;(globalThis as Record<string, unknown>)['window'] = {
      aurora: {
        settings: {
          get: vi.fn(async () => structuredClone(settings)),
          patch: vi.fn(async (p: Record<string, unknown>) => Object.assign(settings, p))
        }
      }
    }
    document.documentElement.dataset.theme = 'dark'
  })

  it('hydrate 后按设置应用主题', async () => {
    const { useAppStore } = await import('../src/renderer/src/state/app')
    await useAppStore.getState().hydrate()
    expect(useAppStore.getState().hydrated).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('setTheme 持久化并立即应用', async () => {
    const { useAppStore } = await import('../src/renderer/src/state/app')
    await useAppStore.getState().hydrate()
    await useAppStore.getState().setTheme('light')
    expect(window.aurora.settings.patch).toHaveBeenCalledWith({ theme: 'light' })
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/theme.test.ts test/app-store.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现**

`src/renderer/src/lib/theme.ts`：
```ts
import type { ThemePref } from '@shared/settings'

export function resolveTheme(pref: ThemePref, systemPrefersDark: boolean): 'dark' | 'light' {
  if (pref === 'system') return systemPrefersDark ? 'dark' : 'light'
  return pref
}

export function applyTheme(mode: 'dark' | 'light'): void {
  document.documentElement.dataset.theme = mode
}

export function systemPrefersDark(): boolean {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true
}
```

`src/renderer/src/state/app.ts`：
```ts
import { create } from 'zustand'
import type { AppSettings, Language, ThemePref } from '@shared/settings'
import { initI18n } from '../lib/i18n'
import { applyTheme, resolveTheme, systemPrefersDark } from '../lib/theme'

interface AppState {
  settings: AppSettings | null
  hydrated: boolean
  hydrate(): Promise<void>
  setTheme(theme: ThemePref): Promise<void>
  setLanguage(language: Language): Promise<void>
}

export const useAppStore = create<AppState>((set, get) => ({
  settings: null,
  hydrated: false,

  async hydrate() {
    const settings = await window.aurora.settings.get()
    initI18n(settings.language)
    applyTheme(resolveTheme(settings.theme, systemPrefersDark()))
    set({ settings, hydrated: true })
    if (settings.theme === 'system') {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
        const cur = get().settings
        if (cur?.theme === 'system') applyTheme(e.matches ? 'dark' : 'light')
      })
    }
  },

  async setTheme(theme) {
    const next = await window.aurora.settings.patch({ theme })
    applyTheme(resolveTheme(theme, systemPrefersDark()))
    set({ settings: next })
  },

  async setLanguage(language) {
    const next = await window.aurora.settings.patch({ language })
    await initI18n(language).changeLanguage(language)
    set({ settings: next })
  }
}))
```

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run test/theme.test.ts test/app-store.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: add theme resolution and persisted app store"
```

---

### Task 8: UI 原语（Button / Card / Badge / Tooltip）

**Files:**
- Create: `src/renderer/src/lib/cn.ts`、`src/renderer/src/components/ui/button.tsx`、`card.tsx`、`badge.tsx`、`tooltip.tsx`、`test/ui-primitives.test.tsx`

**Interfaces:**
- Produces:
  - `cn(...inputs: ClassValue[]): string`
  - `<Button variant?: 'primary' | 'ghost' | 'subtle' size?: 'sm' | 'md' | 'lg' asChild?: false>`
  - `<Card className? children>`、`<Badge tone?: 'accent' | 'positive' | 'neutral'>`
  - `<Tip label children>`（Radix Tooltip 封装，`delayDuration=200`）

- [ ] **Step 1: 写失败测试**

`test/ui-primitives.test.tsx`：
```tsx
// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Button } from '../src/renderer/src/components/ui/button'
import { Badge } from '../src/renderer/src/components/ui/badge'

describe('UI primitives', () => {
  it('Button 渲染并可点击', async () => {
    const onClick = vi.fn()
    render(<Button onClick={onClick}>开始</Button>)
    await userEvent.click(screen.getByRole('button', { name: '开始' }))
    expect(onClick).toHaveBeenCalledTimes(1)
  })
  it('Button primary 变体带渐变令牌类', () => {
    render(<Button variant="primary">P</Button>)
    expect(screen.getByRole('button').className).toContain('bg-[image:var(--accent-gradient)]')
  })
  it('Badge 渲染文本', () => {
    render(<Badge tone="positive">+1</Badge>)
    expect(screen.getByText('+1')).toBeInTheDocument()
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/ui-primitives.test.tsx`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现**

`src/renderer/src/lib/cn.ts`：
```ts
import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
```

`src/renderer/src/components/ui/button.tsx`：
```tsx
import { cva, type VariantProps } from 'class-variance-authority'
import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { cn } from '../../lib/cn'

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-[10px] font-medium transition-all duration-150 select-none outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-50 disabled:pointer-events-none active:scale-[0.98]',
  {
    variants: {
      variant: {
        primary:
          'text-white bg-[image:var(--accent-gradient)] shadow-[0_4px_16px_rgba(99,102,241,0.35)] hover:brightness-110',
        subtle:
          'text-primary bg-surface-2 border border-line hover:border-line-strong hover:bg-elevated',
        ghost: 'text-secondary hover:text-primary hover:bg-surface-2'
      },
      size: {
        sm: 'h-8 px-3 text-[13px]',
        md: 'h-9 px-4 text-sm',
        lg: 'h-11 px-6 text-[15px]'
      }
    },
    defaultVariants: { variant: 'subtle', size: 'md' }
  }
)

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  )
)
Button.displayName = 'Button'
```

`src/renderer/src/components/ui/card.tsx`：
```tsx
import type { HTMLAttributes } from 'react'
import { cn } from '../../lib/cn'

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      className={cn(
        'rounded-[var(--radius-lg)] border border-line bg-surface-1 backdrop-blur-xl shadow-[var(--shadow-card)]',
        className
      )}
      {...props}
    />
  )
}
```

`src/renderer/src/components/ui/badge.tsx`：
```tsx
import { cva, type VariantProps } from 'class-variance-authority'
import type { HTMLAttributes } from 'react'
import { cn } from '../../lib/cn'

const badgeVariants = cva(
  'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tracking-wide',
  {
    variants: {
      tone: {
        accent: 'bg-accent/15 text-accent',
        positive: 'bg-positive/15 text-positive',
        neutral: 'bg-surface-2 text-secondary border border-line'
      }
    },
    defaultVariants: { tone: 'neutral' }
  }
)

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps): React.JSX.Element {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />
}
```

`src/renderer/src/components/ui/tooltip.tsx`：
```tsx
import * as RadixTooltip from '@radix-ui/react-tooltip'
import type { ReactNode } from 'react'

export function Tip({ label, children }: { label: string; children: ReactNode }): React.JSX.Element {
  return (
    <RadixTooltip.Root delayDuration={200}>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          sideOffset={8}
          className="z-50 rounded-lg border border-line bg-elevated px-2.5 py-1.5 text-xs text-primary shadow-lg backdrop-blur-xl"
        >
          {label}
          <RadixTooltip.Arrow className="fill-[var(--bg-elevated)]" />
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  )
}
```

注意：badge 用了 `text-positive`，需在 global.css 的 `@theme inline` 追加（与已有 token 并列）：
```css
--color-positive: var(--positive);
--color-warning: var(--warning);
--color-danger: var(--danger);
```

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run test/ui-primitives.test.tsx`
Expected: PASS（3 个用例）。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: add ui primitives with tests"
```

---

### Task 9: 模块注册表、AppShell 与路由

**Files:**
- Create: `src/renderer/src/modules/manifest.ts`、`src/renderer/src/modules/registry.tsx`、`src/renderer/src/modules/placeholders/page.tsx`、`src/renderer/src/layout/sidebar.tsx`、`src/renderer/src/layout/topbar.tsx`、`src/renderer/src/layout/app-shell.tsx`、`src/renderer/src/app/router.tsx`、`test/registry.test.ts`
- Modify: `src/renderer/src/App.tsx`

**Interfaces:**
- Produces:
  - `interface ModuleManifest { id: string; order: number; route: string; icon: IconName; titleKey: string; descriptionKey?: string }`，`IconName = 'house' | 'presentation' | 'waveform' | 'clock-counter-clockwise' | 'calendar-dots' | 'toolbox' | 'gear-six'`
  - `interface ModuleEntry { manifest: ModuleManifest; Page: LazyExoticComponent<ComponentType> }`
  - `const moduleRegistry: ModuleEntry[]`（7 个模块，仪表盘真实页面 + 6 个占位）
  - `getNavModules(): ModuleSet[]`（按 order 排序）— 供侧栏使用
  - 路由路径：`/` `/teleprompter` `/recognize` `/records` `/calendar` `/toolbox` `/settings`

- [ ] **Step 1: 写失败测试**

`test/registry.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { moduleRegistry, getNavModules } from '../src/renderer/src/modules/registry'

describe('module registry', () => {
  it('id 与 route 唯一', () => {
    const ids = moduleRegistry.map((m) => m.manifest.id)
    const routes = moduleRegistry.map((m) => m.manifest.route)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(routes).size).toBe(routes.length)
  })
  it('按 order 排序且包含 7 个模块', () => {
    const nav = getNavModules()
    expect(nav).toHaveLength(7)
    const orders = nav.map((m) => m.order)
    expect(orders).toEqual([...orders].sort((a, b) => a - b))
  })
  it('每个模块都有 titleKey 与 icon', () => {
    for (const m of moduleRegistry) {
      expect(m.manifest.titleKey).toMatch(/^nav\./)
      expect(m.manifest.icon).toBeTruthy()
    }
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/registry.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 manifest、占位页与注册表**

`src/renderer/src/modules/manifest.ts`：
```ts
export type IconName =
  | 'house'
  | 'presentation'
  | 'waveform'
  | 'clock-counter-clockwise'
  | 'calendar-dots'
  | 'toolbox'
  | 'gear-six'

export interface ModuleManifest {
  id: string
  order: number
  route: string
  icon: IconName
  titleKey: string
  descriptionKey?: string
}
```

`src/renderer/src/modules/placeholders/page.tsx`：
```tsx
import { useTranslation } from 'react-i18next'
import { Sparkle } from '@phosphor-icons/react'

export function UnderConstructionPage(): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-1">
        <Sparkle size={26} className="text-accent" />
      </div>
      <h2 className="text-lg font-semibold">{t('common.comingSoon')}</h2>
      <p className="max-w-sm text-sm text-secondary">{t('common.comingSoonHint')}</p>
    </div>
  )
}
```

`src/renderer/src/modules/registry.tsx`：
```tsx
import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import type { ModuleManifest } from './manifest'
import { UnderConstructionPage } from './placeholders/page'

export interface ModuleEntry {
  manifest: ModuleManifest
  Page: LazyExoticComponent<ComponentType>
}

const placeholder = lazy(async () => ({ default: UnderConstructionPage }))

export const moduleRegistry: ModuleEntry[] = [
  {
    manifest: { id: 'dashboard', order: 0, route: '/', icon: 'house', titleKey: 'nav.dashboard' },
    Page: lazy(async () => import('./dashboard/page'))
  },
  {
    manifest: { id: 'teleprompter', order: 1, route: '/teleprompter', icon: 'presentation', titleKey: 'nav.teleprompter', descriptionKey: 'dashboard.cardTeleprompter' },
    Page: placeholder
  },
  {
    manifest: { id: 'recognize', order: 2, route: '/recognize', icon: 'waveform', titleKey: 'nav.recognize', descriptionKey: 'dashboard.cardRecognize' },
    Page: placeholder
  },
  {
    manifest: { id: 'records', order: 3, route: '/records', icon: 'clock-counter-clockwise', titleKey: 'nav.records' },
    Page: placeholder
  },
  {
    manifest: { id: 'calendar', order: 4, route: '/calendar', icon: 'calendar-dots', titleKey: 'nav.calendar', descriptionKey: 'dashboard.cardCalendar' },
    Page: placeholder
  },
  {
    manifest: { id: 'toolbox', order: 5, route: '/toolbox', icon: 'toolbox', titleKey: 'nav.toolbox', descriptionKey: 'dashboard.cardToolbox' },
    Page: placeholder
  },
  {
    manifest: { id: 'settings', order: 6, route: '/settings', icon: 'gear-six', titleKey: 'nav.settings' },
    Page: placeholder
  }
]

export function getNavModules(): { id: string; order: number }[] {
  return moduleRegistry
    .map((m) => ({ id: m.manifest.id, order: m.manifest.order }))
    .sort((a, b) => a.order - b.order)
}
```

注：dashboard 页面文件在 Task 10 创建；先在 `src/renderer/src/modules/dashboard/page.tsx` 放一个临时存根（Task 10 整体替换）：
```tsx
export default function DashboardPage(): React.JSX.Element {
  return <div>Dashboard</div>
}
```

- [ ] **Step 4: 布局与路由（完整结构）**

`src/renderer/src/layout/sidebar.tsx`：
```tsx
import { useTranslation } from 'react-i18next'
import { NavLink } from 'react-router-dom'
import {
  CalendarDots,
  ClockCounterClockwise,
  GearSix,
  House,
  Presentation,
  Toolbox,
  Waveform
} from '@phosphor-icons/react'
import type { IconName } from '../modules/manifest'
import { moduleRegistry } from '../modules/registry'
import { Tip } from '../components/ui/tooltip'
import { cn } from '../lib/cn'

const icons: Record<IconName, typeof House> = {
  house: House,
  presentation: Presentation,
  waveform: Waveform,
  'clock-counter-clockwise': ClockCounterClockwise,
  'calendar-dots': CalendarDots,
  toolbox: Toolbox,
  'gear-six': GearSix
}

export function Sidebar(): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <aside className="flex w-[76px] shrink-0 flex-col items-center gap-1 border-r border-line bg-surface-1/60 py-4 backdrop-blur-xl">
      <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-2xl bg-[image:var(--accent-gradient)] text-[15px] font-bold text-white shadow-[0_6px_20px_rgba(99,102,241,0.45)]">
        A
      </div>
      {[...moduleRegistry]
        .sort((a, b) => a.manifest.order - b.manifest.order)
        .map(({ manifest }) => {
          const Icon = icons[manifest.icon]
          return (
            <Tip key={manifest.id} label={t(manifest.titleKey)}>
              <NavLink
                to={manifest.route}
                end={manifest.route === '/'}
                data-testid={`nav-${manifest.id}`}
                className={({ isActive }) =>
                  cn(
                    'relative flex h-10 w-10 items-center justify-center rounded-xl text-secondary transition-colors duration-150 hover:bg-surface-2 hover:text-primary',
                    isActive && 'bg-surface-2 text-accent'
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && (
                      <span className="absolute -left-[14px] h-5 w-[3px] rounded-full bg-[image:var(--accent-gradient)]" />
                    )}
                    <Icon size={20} weight={isActive ? 'fill' : 'regular'} />
                  </>
                )}
              </NavLink>
            </Tip>
          )
        })}
    </aside>
  )
}
```

`src/renderer/src/layout/topbar.tsx`：
```tsx
import { useTranslation } from 'react-i18next'
import { MoonStars, SunDim, Translate } from '@phosphor-icons/react'
import { useAppStore } from '../state/app'
import { useLocation } from 'react-router-dom'
import { moduleRegistry } from '../modules/registry'
import { Button } from '../components/ui/button'

export function TopBar(): React.JSX.Element {
  const { t } = useTranslation()
  const { settings, setTheme, setLanguage } = useAppStore()
  const location = useLocation()
  const current = moduleRegistry.find((m) => m.manifest.route === location.pathname)
  const isDark = document.documentElement.dataset.theme !== 'light'

  return (
    <header
      className="flex h-11 shrink-0 items-center justify-between border-b border-line px-5"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      <h1 className="text-[13px] font-semibold tracking-wide text-primary">
        {current ? t(current.manifest.titleKey) : t('common.appName')}
      </h1>
      <div className="flex items-center gap-1" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        <Button
          variant="ghost"
          size="sm"
          data-testid="lang-toggle"
          onClick={() => void setLanguage(settings?.language === 'zh-CN' ? 'en-US' : 'zh-CN')}
          aria-label={t('common.switchLanguage')}
        >
          <Translate size={16} />
          <span className="text-[11px] font-semibold uppercase">{settings?.language === 'zh-CN' ? '中' : 'EN'}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-testid="theme-toggle"
          onClick={() => void setTheme(isDark ? 'light' : 'dark')}
          aria-label={t('common.switchTheme')}
        >
          {isDark ? <MoonStars size={16} /> : <SunDim size={16} />}
        </Button>
      </div>
    </header>
  )
}
```

`src/renderer/src/layout/app-shell.tsx`：
```tsx
import { Outlet } from 'react-router-dom'
import { Sidebar } from './sidebar'
import { TopBar } from './topbar'
import { TooltipProvider } from '@radix-ui/react-tooltip'

export function AppShell(): React.JSX.Element {
  return (
    <TooltipProvider>
      <div className="flex h-full">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar />
          <main className="min-h-0 flex-1 overflow-auto p-6">
            <Outlet />
          </main>
        </div>
      </div>
    </TooltipProvider>
  )
}
```

`src/renderer/src/app/router.tsx`：
```tsx
import { Suspense } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AppShell } from '../layout/app-shell'
import { moduleRegistry } from '../modules/registry'
import { UnderConstructionPage } from '../modules/placeholders/page'

export function AppRouter(): React.JSX.Element {
  return (
    <MemoryRouter>
      <Routes>
        <Route element={<AppShell />}>
          {moduleRegistry.map(({ manifest, Page }) => (
            <Route
              key={manifest.id}
              path={manifest.route}
              element={
                <Suspense fallback={<UnderConstructionPage />}>
                  <Page />
                </Suspense>
              }
            />
          ))}
        </Route>
      </Routes>
    </MemoryRouter>
  )
}
```

`src/renderer/src/App.tsx`（整体替换）：
```tsx
import { useEffect } from 'react'
import { AppRouter } from './app/router'
import { useAppStore } from './state/app'

export function App(): React.JSX.Element {
  const { hydrated, hydrate } = useAppStore()
  useEffect(() => {
    void hydrate()
  }, [hydrate])
  if (!hydrated) {
    return <div className="h-full bg-app" />
  }
  return (
    <>
      <div className="aurora-backdrop" aria-hidden />
      <AppRouter />
    </>
  )
}
```

- [ ] **Step 5: 验证**

Run: `npx vitest run test/registry.test.ts && npm run typecheck`
Expected: PASS 且类型通过。
Run: `npm run dev` — 左侧图标栏、顶栏标题随路由切换、主题/语言按钮可用。

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: add module registry, app shell and routing"
```

---

### Task 10: Dashboard 页面（问候 / 统计 / 模块卡 / 最近活动 / 星罐占位）

**Files:**
- Create: `src/renderer/src/modules/dashboard/page.tsx`（整体替换存根）、`src/renderer/src/modules/dashboard/components/hero.tsx`、`stat-card.tsx`、`module-grid.tsx`、`recent-list.tsx`、`star-jar.tsx`、`src/renderer/src/lib/time.ts`、`test/dashboard.test.tsx`、`test/time.test.ts`

**Interfaces:**
- Consumes: `moduleRegistry`、`Card`、`Badge`、`useAppStore`、i18n 键 `dashboard.*`。
- Produces:
  - `greetingKeyForHour(hour: number): 'dashboard.greetingMorning' | '...Afternoon' | '...Evening' | '...Night'`（5–11 早、12–17 下午、18–22 晚、其余夜深）
  - Dashboard 数据以 `DashboardSnapshot` 形状的零值占位（`statTotal=0, streak=0, points=0, recent=[]`），Plan 3/4 接真实 `LibraryService` 时仅替换数据源。

- [ ] **Step 1: 写失败测试**

`test/time.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { greetingKeyForHour } from '../src/renderer/src/lib/time'

describe('greetingKeyForHour', () => {
  it('按小时区间返回问候键', () => {
    expect(greetingKeyForHour(6)).toBe('dashboard.greetingMorning')
    expect(greetingKeyForHour(13)).toBe('dashboard.greetingAfternoon')
    expect(greetingKeyForHour(20)).toBe('dashboard.greetingEvening')
    expect(greetingKeyForHour(2)).toBe('dashboard.greetingNight')
  })
})
```

`test/dashboard.test.tsx`：
```tsx
// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { initI18n } from '../src/renderer/src/lib/i18n'
import DashboardPage from '../src/renderer/src/modules/dashboard/page'

beforeAll(() => { initI18n('zh-CN') })

describe('DashboardPage', () => {
  it('渲染问候、三项统计与四个模块卡', () => {
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    )
    expect(screen.getByTestId('dash-greeting')).toBeInTheDocument()
    expect(screen.getByTestId('stat-total')).toBeInTheDocument()
    expect(screen.getByTestId('stat-streak')).toBeInTheDocument()
    expect(screen.getByTestId('stat-points')).toBeInTheDocument()
    expect(screen.getAllByTestId(/module-card-/)).toHaveLength(4)
    expect(screen.getByText('还没有练习记录，去识别一段音频开始吧。')).toBeInTheDocument()
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/time.test.ts test/dashboard.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 实现 time 工具与组件**

`src/renderer/src/lib/time.ts`：
```ts
export type GreetingKey =
  | 'dashboard.greetingMorning'
  | 'dashboard.greetingAfternoon'
  | 'dashboard.greetingEvening'
  | 'dashboard.greetingNight'

export function greetingKeyForHour(hour: number): GreetingKey {
  if (hour >= 5 && hour < 12) return 'dashboard.greetingMorning'
  if (hour >= 12 && hour < 18) return 'dashboard.greetingAfternoon'
  if (hour >= 18 && hour < 23) return 'dashboard.greetingEvening'
  return 'dashboard.greetingNight'
}
```

`hero.tsx`：
```tsx
import { useTranslation } from 'react-i18next'
import { greetingKeyForHour } from '../../../lib/time'

export function Hero(): React.JSX.Element {
  const { t } = useTranslation()
  const hour = new Date().getHours()
  return (
    <div data-testid="dash-greeting">
      <h2 className="text-2xl font-bold tracking-tight">
        {t(greetingKeyForHour(hour))}
        <span className="ml-2 bg-[image:var(--accent-gradient)] bg-clip-text text-transparent">Aurora</span>
      </h2>
      <p className="mt-1 text-sm text-secondary">{t('dashboard.subtitle')}</p>
    </div>
  )
}
```

`stat-card.tsx`：
```tsx
import type { ReactNode } from 'react'
import { Card } from '../../../components/ui/card'

export function StatCard(props: {
  id: string
  label: string
  value: number
  unit: string
  icon: ReactNode
}): React.JSX.Element {
  return (
    <Card data-testid={props.id} className="flex items-center justify-between p-4">
      <div>
        <p className="text-xs text-secondary">{props.label}</p>
        <p className="mt-1 text-2xl font-bold tabular-nums">
          {props.value}
          <span className="ml-1 text-xs font-normal text-faint">{props.unit}</span>
        </p>
      </div>
      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent">
        {props.icon}
      </div>
    </Card>
  )
}
```

`module-grid.tsx`：
```tsx
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import {
  CalendarDots,
  Presentation,
  Toolbox,
  Waveform,
  ArrowRight
} from '@phosphor-icons/react'
import { Card } from '../../../components/ui/card'

const cards = [
  { id: 'teleprompter', route: '/teleprompter', icon: Presentation, descKey: 'dashboard.cardTeleprompter' },
  { id: 'recognize', route: '/recognize', icon: Waveform, descKey: 'dashboard.cardRecognize' },
  { id: 'calendar', route: '/calendar', icon: CalendarDots, descKey: 'dashboard.cardCalendar' },
  { id: 'toolbox', route: '/toolbox', icon: Toolbox, descKey: 'dashboard.cardToolbox' }
] as const

export function ModuleGrid(): React.JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return (
    <div className="grid grid-cols-2 gap-3">
      {cards.map(({ id, route, icon: Icon, descKey }) => (
        <Card
          key={id}
          data-testid={`module-card-${id}`}
          role="button"
          tabIndex={0}
          onClick={() => navigate(route)}
          onKeyDown={(e) => e.key === 'Enter' && navigate(route)}
          className="group cursor-pointer p-4 transition-all duration-200 hover:border-line-strong hover:bg-elevated"
        >
          <div className="flex items-start justify-between">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/10 text-accent transition-colors group-hover:bg-accent/20">
              <Icon size={18} />
            </div>
            <ArrowRight size={14} className="mt-1 text-faint transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-accent" />
          </div>
          <h3 className="mt-3 text-sm font-semibold">{t(`nav.${id}`)}</h3>
          <p className="mt-0.5 line-clamp-1 text-xs text-faint">{t(descKey)}</p>
        </Card>
      ))}
    </div>
  )
}
```

`recent-list.tsx`：
```tsx
import { useTranslation } from 'react-i18next'
import { Card } from '../../../components/ui/card'

export function RecentList({ items }: { items: unknown[] }): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <Card className="p-4">
      <h3 className="text-sm font-semibold">{t('dashboard.sectionRecent')}</h3>
      {items.length === 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-faint">{t('dashboard.recentEmpty')}</p>
      ) : null}
    </Card>
  )
}
```

`star-jar.tsx`：
```tsx
import { useTranslation } from 'react-i18next'
import { Card } from '../../../components/ui/card'

export function StarJar({ points }: { points: number }): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <Card className="relative overflow-hidden p-4" data-testid="star-jar">
      <h3 className="text-sm font-semibold">{t('dashboard.sectionStarJar')}</h3>
      <div className="relative mx-auto mt-3 flex h-36 w-28 items-end justify-center rounded-b-[42%] rounded-t-[38%] border border-line-strong bg-gradient-to-b from-white/5 to-accent/10 backdrop-blur-sm">
        <div className="absolute inset-x-2 bottom-2 h-16 rounded-b-[40%] bg-accent/15 blur-md" />
        <div className="absolute bottom-6 flex gap-1">
          {Array.from({ length: Math.min(points, 12) }).map((_, i) => (
            <span
              key={i}
              className="inline-block h-2 w-2 rotate-45 rounded-[2px] bg-[image:var(--accent-gradient)] opacity-80"
            />
          ))}
        </div>
      </div>
      <p className="mt-3 text-center text-[11px] leading-relaxed text-faint">{t('dashboard.starJarHint')}</p>
    </Card>
  )
}
```

`page.tsx`（整体替换存根）：
```tsx
import { useTranslation } from 'react-i18next'
import { Fire, Star, Waveform } from '@phosphor-icons/react'
import { Badge } from '../../components/ui/badge'
import { Hero } from './components/hero'
import { StatCard } from './components/stat-card'
import { ModuleGrid } from './components/module-grid'
import { RecentList } from './components/recent-list'
import { StarJar } from './components/star-jar'

const snapshot = { total: 0, streak: 0, points: 0, recent: [] as unknown[] }

export default function DashboardPage(): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="mx-auto grid max-w-5xl grid-cols-[1fr_320px] gap-5">
      <div className="flex flex-col gap-5">
        <Hero />
        <div className="grid grid-cols-3 gap-3">
          <StatCard id="stat-total" label={t('dashboard.statTotal')} value={snapshot.total} unit={t('dashboard.statUnitTimes')} icon={<Waveform size={18} />} />
          <StatCard id="stat-streak" label={t('dashboard.statStreak')} value={snapshot.streak} unit={t('dashboard.statUnitDays')} icon={<Fire size={18} />} />
          <StatCard id="stat-points" label={t('dashboard.statPoints')} value={snapshot.points} unit={t('dashboard.statUnitPoints')} icon={<Star size={18} />} />
        </div>
        <section>
          <div className="mb-2 flex items-center gap-2">
            <h3 className="text-sm font-semibold">{t('dashboard.sectionModules')}</h3>
            <Badge tone="accent">v0.1</Badge>
          </div>
          <ModuleGrid />
        </section>
      </div>
      <div className="flex flex-col gap-5">
        <RecentList items={snapshot.recent} />
        <StarJar points={snapshot.points} />
      </div>
    </div>
  )
}
```

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run test/time.test.ts test/dashboard.test.tsx`
Expected: PASS。
Run: `npm run dev` — 首页完整呈现（问候、统计零值、四张模块卡、空态文案、星罐）。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: build dashboard page with hero, stats, module cards and star jar placeholder"
```

---

### Task 11: 热力图数据工具 + 迷你日历卡片

**Files:**
- Create: `src/renderer/src/lib/heatmap.ts`、`src/renderer/src/modules/dashboard/components/mini-calendar.tsx`、`test/heatmap.test.ts`
- Modify: `src/renderer/src/modules/dashboard/page.tsx`（右栏加入 MiniCalendar）

**Interfaces:**
- Produces:
  - `getLevel(count: number): 0 | 1 | 2 | 3 | 4`（阈值：≥1→1，≥2→2，≥4→3，≥7→4）
  - `buildHeatmapWeeks(end: Date, weeks: number): { date: string; count: number; level: 0|1|2|3|4 }[][]`（周一为一周首日；count 由调用方注入，工具接受 `counts: Record<string, number>`）
  - 修正后的签名：`buildHeatmapWeeks(end: Date, weeks: number, counts?: Record<string, number>)`

- [ ] **Step 1: 写失败测试**

`test/heatmap.test.ts`：
```ts
import { describe, expect, it } from 'vitest'
import { buildHeatmapWeeks, getLevel } from '../src/renderer/src/lib/heatmap'

describe('getLevel', () => {
  it('按阈值分五档', () => {
    expect(getLevel(0)).toBe(0)
    expect(getLevel(1)).toBe(1)
    expect(getLevel(2)).toBe(2)
    expect(getLevel(3)).toBe(2)
    expect(getLevel(4)).toBe(3)
    expect(getLevel(7)).toBe(4)
    expect(getLevel(99)).toBe(4)
  })
})

describe('buildHeatmapWeeks', () => {
  it('生成指定周数、周一对齐、日期格式 YYYY-MM-DD', () => {
    const weeks = buildHeatmapWeeks(new Date(2026, 11, 17), 4, { '2026-12-17': 5 })
    expect(weeks).toHaveLength(4)
    for (const w of weeks) expect(w).toHaveLength(7)
    const last = weeks[3]!
    const lastDates = last.map((d) => d.date)
    expect(lastDates).toContain('2026-12-17')
    const first = new Date(`${weeks[0]![0]!.date}T00:00:00`)
    expect(first.getDay()).toBe(1)
    const cell = last.find((d) => d.date === '2026-12-17')!
    expect(cell.count).toBe(5)
    expect(cell.level).toBe(3)
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run test/heatmap.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`src/renderer/src/lib/heatmap.ts`：
```ts
export interface HeatCell {
  date: string
  count: number
  level: 0 | 1 | 2 | 3 | 4
}

export function getLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count >= 7) return 4
  if (count >= 4) return 3
  if (count >= 2) return 2
  if (count >= 1) return 1
  return 0
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function buildHeatmapWeeks(
  end: Date,
  weeks: number,
  counts: Record<string, number> = {}
): HeatCell[][] {
  const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate())
  const dow = (endDay.getDay() + 6) % 7 // 周一=0
  const endMonday = new Date(endDay)
  endMonday.setDate(endDay.getDate() - dow)

  const result: HeatCell[][] = []
  for (let w = weeks - 1; w >= 0; w--) {
    const week: HeatCell[] = []
    for (let d = 0; d < 7; d++) {
      const day = new Date(endMonday)
      day.setDate(endMonday.getDate() - w * 7 + d)
      const date = toIsoDate(day)
      const count = counts[date] ?? 0
      week.push({ date, count, level: getLevel(count) })
    }
    result.push(week)
  }
  return result
}
```

`mini-calendar.tsx`：
```tsx
import { useTranslation } from 'react-i18next'
import { Card } from '../../../components/ui/card'
import { buildHeatmapWeeks, type HeatCell } from '../../../lib/heatmap'
import { cn } from '../../../lib/cn'

const levelClass: Record<HeatCell['level'], string> = {
  0: 'bg-[var(--heat-0)]',
  1: 'bg-[var(--heat-1)]',
  2: 'bg-[var(--heat-2)]',
  3: 'bg-[var(--heat-3)]',
  4: 'bg-[var(--heat-4)]'
}

export function MiniCalendar({ counts }: { counts?: Record<string, number> }): React.JSX.Element {
  const { t } = useTranslation()
  const weeks = buildHeatmapWeeks(new Date(), 12, counts)
  return (
    <Card className="p-4" data-testid="mini-calendar">
      <h3 className="text-sm font-semibold">{t('nav.calendar')}</h3>
      <div className="mt-3 flex gap-1">
        {weeks.map((week, wi) => (
          <div key={wi} className="flex flex-col gap-1">
            {week.map((cell) => (
              <div
                key={cell.date}
                title={`${cell.date} · ${cell.count}`}
                className={cn('h-2.5 w-2.5 rounded-[3px]', levelClass[cell.level])}
              />
            ))}
          </div>
        ))}
      </div>
    </Card>
  )
}
```

`page.tsx` 修改——右栏在 `RecentList` 与 `StarJar` 之间插入：
```tsx
import { MiniCalendar } from './components/mini-calendar'
// ...
<RecentList items={snapshot.recent} />
<MiniCalendar />
<StarJar points={snapshot.points} />
```

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run test/heatmap.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: add heatmap utils and mini calendar card"
```

---

### Task 12: Playwright Electron 冒烟测试与收尾

**Files:**
- Create: `playwright.config.ts`、`e2e/smoke.spec.ts`
- Modify: `src/renderer/src/layout/topbar.tsx`（已含 data-testid，无需改）

**Interfaces:**
- Consumes: 构建产物 `out/main/index.js`；`data-testid`：`theme-toggle`、`lang-toggle`、`nav-teleprompter`、`dash-greeting`。

- [ ] **Step 1: 写冒烟测试**

`playwright.config.ts`：
```ts
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: 0,
  workers: 1
})
```

`e2e/smoke.spec.ts`：
```ts
import { _electron as electron, expect, test } from '@playwright/test'

test('应用启动、主题与语言切换、路由可达', async () => {
  const app = await electron.launch({ args: ['out/main/index.js'] })
  const window = await app.firstWindow()
  await expect(window.getByTestId('dash-greeting')).toBeVisible()
  await expect(window.getByTestId('stat-total')).toBeVisible()

  // 主题切换：默认暗色 → 亮色
  expect(await window.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
  await window.getByTestId('theme-toggle').click()
  expect(await window.evaluate(() => document.documentElement.dataset.theme)).toBe('light')

  // 语言切换：中文 → 英文（顶层标题变化）
  await window.getByTestId('lang-toggle').click()
  await expect(window.getByRole('heading', { name: /Good|morning|afternoon|evening|night/i })).toBeVisible()

  // 路由：点击提词器显示建设中占位
  await window.getByTestId('nav-teleprompter').click()
  await expect(window.getByText('Coming soon')).toBeVisible()

  await app.close()
})
```

- [ ] **Step 2: 运行**

Run: `npm run test:e2e`
Expected: 1 passed。若首窗加载慢导致超时，确认 `ready-to-show` 逻辑并放宽 `timeout`。

- [ ] **Step 3: 全量回归**

Run: `npm run typecheck && npm test && npm run build`
Expected: 全部通过（vitest 约 8 个测试文件、20+ 用例）。

- [ ] **Step 4: 收尾提交**

```bash
git add -A
git commit -m "test: add playwright electron smoke test and finalize foundation"
```

---

## 自检（写计划时已完成）

- **Spec 覆盖**：M0（脚手架/令牌/IPC/二进制占位/typecheck）与 M1（设计系统/Dashboard 壳/日历组件/星罐占位/布局）全部落位；M2+ 明确交棒后续计划。
- **占位扫描**：无 TBD/TODO；所有步骤含可执行命令或完整代码。
- **类型一致性**：`deepMerge/DEFAULT_SETTINGS`（Task 3）→ SettingsService（4）→ IPC（5）→ store（7）逐级引用一致；`IconName`（9）与 registry 使用一致；`HeatCell`（11）与 MiniCalendar 一致。

## 后续计划（每个里程碑边界处再落笔，保证类型与实现一致）

- **计划 2**：播放引擎（E1 MediaElement / E2 PCM+Worklet）与提词器三模式（M2+M3）。
- **计划 3**：whisper.cpp Provider、识别队列、材料/记录模型、结果编辑器、送入提词器闭环、TTS Provider（M4+M5）。
- **计划 4**：学习日历/双维度积分/3D 星罐、本周抽题、sherpa 质量层与模型管理器（M6+M7+本周任务）。
- **计划 5**：媒体工具箱、模块 SDK 文档与脚手架、打磨、NSIS 打包与用户旅程验收（M8+M9）。

