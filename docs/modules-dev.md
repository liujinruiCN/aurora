# Aurora 模块开发指南（模块 SDK）

> 面向本项目作者自己：从零新增一个模块的完整路径——渲染层注册、主进程服务与 IPC、i18n、状态与组件复用、测试、打包注意，最后以「单词卡片模块」做纸面 walk-through。
> 约定：模块 == 仓库内代码 + 本指南 + 脚手架（`npm run gen:module`），不做动态第三方插件加载。Plan-5 T2 交付，与 `docs/superpowers/specs/2026-12-17-aurora-design.md` §5.6 一致。

---

## 1. 快速开始

```bash
npm run gen:module word-card -- --title-zh 单词卡片 --title-en "Word Cards"
```

脚本会：

1. 生成 `src/renderer/src/modules/word-card/{manifest.ts,page.tsx,module.test.tsx}`；
2. 向 `src/renderer/src/modules/registry.tsx` 插入 import + lazy 注册项（`// @gen-module:word-card` 幂等标记）；
3. 向 `src/renderer/src/locales/{zh-CN,en-US}.ts` 插入 `'word-card': { title }` 命名空间（recognize 之后）与 `nav.'word-card'` 侧栏文案。

然后 `npm run dev`：侧栏自动出现新模块。脚本重复运行同一 id、id 非法或目标文件缺失都会明确报错退出（不写任何文件）。`--dir` 可指定仓库根（测试用临时目录）。

生成后必做：换成自己的图标（§2.3），把占位页换成真实功能，最后 `npm run typecheck && npm test`。

---

## 2. 模块解剖

### 2.1 manifest 字段

`src/renderer/src/modules/<id>/manifest.ts` —— 由 `gen:module` 生成，导出 `manifest` 对象，registry 直接引用：

```ts
import type { ModuleManifest } from '../manifest'

export const manifest: ModuleManifest = {
  id: 'word-card',            // 唯一；路由与 IPC 命名都基于它
  order: 7,                   // 侧栏排序（小到大）
  route: '/word-card',        // 唯一；'/' 只给 dashboard
  icon: 'presentation',       // IconName 联合的成员（§2.3）
  titleKey: 'nav.word-card',  // 侧栏/顶栏标题（nav.*）
  descriptionKey: 'dashboard.cardWordCard' // 可选；存在才出现 Dashboard 卡片（§2.4）
}
```

类型定义在 `src/renderer/src/modules/manifest.ts`（`ModuleManifest` 与 `IconName`）。已有模块的 manifest 目前内联在 `registry.tsx` 的注册项里；新模块统一走 `<id>/manifest.ts` 导出，registry 只引用。

### 2.2 页面 lazy 注册（registry.tsx）

`src/renderer/src/modules/registry.tsx` 是唯一的注册表（手动维护，`// @gen-module:<id>` 为脚手架标记）：

```tsx
import { manifest as wordCardManifest } from './word-card/manifest'

export const moduleRegistry: ModuleEntry[] = [
  // …
  {
    manifest: wordCardManifest,
    Page: lazy(async () => import('./word-card/page'))
  }
]
```

- 页面组件必须是 `default export`，由 `app/router.tsx` 按 `manifest.route` 挂到 `MemoryRouter`，Suspense fallback 为占位页；
- `test/registry.test.ts` 校验 id/route 唯一、order 排序、`titleKey` 以 `nav.` 开头——新模块不要绕开这些约束；
- 侧栏（`layout/sidebar.tsx`）与顶栏（`layout/topbar.tsx`）都从 registry 读取，无需改布局代码。

### 2.3 图标

图标是两处登记：

1. `src/renderer/src/modules/manifest.ts` 的 `IconName` 联合加一项（如 `'cards'`）；
2. `src/renderer/src/modules/icons.ts` 的 `moduleIcons` 映射加一行（`@phosphor-icons/react` 的 `Icon` 组件）。

缺任何一处都会在 typecheck 阶段报 `IconName` 未覆盖/不存在。侧栏与 Dashboard 卡片共用该映射，`weight`（fill/regular）由调用方控制。

### 2.4 Dashboard 卡片自动出现条件

`modules/dashboard/components/module-grid.tsx` 过滤 `manifest.descriptionKey !== undefined` 生成卡片——即 **manifest 有 `descriptionKey` 就自动出现 Dashboard 卡片**，没有就只出现在侧栏。启用步骤：

1. manifest 加 `descriptionKey: 'dashboard.cardWordCard'`；
2. 两个 locale 的 `dashboard` 命名空间补同名短文案（一行，如「翻卡记忆单词」）；
3. 无需改 dashboard 代码。

---

## 3. 主进程服务与 IPC

### 3.1 服务工厂（createXxxService）

主进程能力一律是「工厂函数 + 显式依赖注入」，放 `src/main/services/<id>.ts`，便于纯函数式测试：

```ts
export interface WordCardService {
  list(): Promise<WordCardEntry[]>
  importDeck(path: string): Promise<WordCardImportResult>
}

export function createWordCardService(file: string): WordCardService {
  // 依赖（目录/文件路径、ffmpeg 路径、broadcast 等）全部由调用方传入
}
```

参照 `services/toolbox.ts`、`services/tts.ts`：不读 `app.getPath()` 之类单例，路径由 `main/index.ts` 组装后注入。

### 3.2 接线：registerXxxServices 模式（bindXxx）

IPC 注册集中在 `src/main/ipc.ts`：每个域一个 `bindXxx(ipc: IpcHandleLike, deps)` 函数（`IpcHandleLike` 使测试可注入假 `ipcMain`），再在 `src/main/index.ts` 的 `app.whenReady()` 里按顺序接线：

```ts
// src/main/index.ts
bindWordCard(ipcMain, createWordCardService(join(auroraDir, 'word-card', 'deck.json')))
```

约定：`<id>` 相关的 bind 函数命名 `bindXxx`、服务 `createXxxService`，一次模块一组；有广播时依赖注入 `broadcast`（实现见 §3.6）。

### 3.3 IPC 通道命名

- 模块自有通道统一 `mod:<id>:<method>`，如 `mod:word-card:list`、`mod:word-card:import`；
- 通道字符串只出现在 `src/shared/ipc.ts` 的 `IPC` 常量表（唯一事实源），renderer/main/preload 三方引用同一常量；
- 请求-响应走 `ipcRenderer.invoke` ↔ `ipcMain.handle`；长任务沿用 models/toolbox 既有模式：invoke 立即返回 id，进度/结果走广播事件（§3.6）。

### 3.4 入参校验惯例

所有 `ipcMain.handle` 入口先校验再交给服务：

- 路径：`assertPath(value)`（`src/main/ipc.ts` 私有助手：`typeof === 'string' && existsSync`），失败抛 `invalid path`；
- 枚举：只接受共享常量里的白名单（如 `TOOLBOX_TASKS.includes(task)`、目标格式白名单），拒绝时抛具体错误（`invalid toolbox task`）；
- 数值边界：`Number.isFinite` + 上下界（如 `0 ≤ startSec < endSec ≤ 86400`）；
- 不信任任何 renderer 传入的结构：`payload ?? {}` + 逐字段断言，禁止把收件对象直接透传底层（spawn 参数一律数组，禁 shell 字符串拼接）。

校验矩阵要有测试（见 §7.3 的 `test/ipc-bind.test.ts` 模式）。

### 3.5 preload 白名单步骤

`src/preload/index.ts` 是安全边界：renderer 只能调用这里显式声明的方法。新增一个 IPC 的完整步骤：

1. `src/shared/ipc.ts`：`IPC` 常量表加通道 + `AuroraApi` 接口加方法签名（如 `wordCard: { list(): Promise<WordCardEntry[]> }`）；
2. `src/preload/index.ts`：在 `api` 对象对应域里实现 `ipcRenderer.invoke(IPC.xxx, …)`；订阅型事件必须返回退订函数且用同一 listener 引用 `removeListener`（参照 toolbox `onProgress`）；
3. `src/preload/index.d.ts` 的 `Window.aurora` 类型自动跟随 `AuroraApi`，无需手改；
4. renderer 侧只通过 `window.aurora.<域>.<方法>` 调用，禁止直接 `ipcRenderer`（contextIsolation 开启，拿不到）。

### 3.6 广播事件（主进程 → 渲染进程）

```ts
// main/index.ts
broadcast: (channel, payload) => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, payload)
}
```

事件载荷带关联 id（如 `taskId`），preload 的 `onXxx(cb)` 返回退订函数；页面卸载时退订，避免重复监听。

### 3.7 共享类型放 src/shared

- 放 `src/shared/<id>.ts`：类型、常量、纯函数。**零 Node / 零 DOM 依赖**——node 与 web 两套 tsconfig 同时编译它（`electron.vite.config.ts` 中 `@shared` 别名），出现 `node:fs`、`window`、`document` 都会崩另一侧；
- 复杂解析逻辑放 `src/shared/<id>/`（参照 `src/shared/transcript/`），可被主进程与 renderer 同时单测；
- 校验谓词（如后缀白名单）与 UI 文案枚举同源，避免两侧漂移。

---

## 4. i18n

- 命名空间 `<id>.*`：`src/renderer/src/locales/zh-CN.ts` / `en-US.ts` 的 `translation` 顶层加 `'<id>': { … }`（带连字符的 id 必须加引号）；
- **zh/en 严格对等**：`test/i18n-parity.test.ts` 比较两边键集合，单边新增即失败；
- 页面内 `const { t } = useTranslation()`，键写全路径：`t('word-card.title')`；带参数用 `t('x.failed', { error })`；
- 共享文案（「建设中」等）复用 `common.*`，不要复制；
- `nav.<id>` 给侧栏到顶栏的模块标题；`dashboard.card<Xxx>` 给 Dashboard 卡片描述（若启用）。

---

## 5. 状态管理惯例

- zustand，store 放 `src/renderer/src/state/`（`app / player / recognize / records / stats / toast`），一 store 一文件，导出 `useXxxStore`；
- `create<State>((set, get) => ...)`；异步动作里合并并发：在途请求共享同一 Promise（参照 `state/stats.ts` 的 `inflight`）；
- 事件回调里读最新状态用 `useXxxStore.getState()`，不要在渲染闭包里拿快照（toolbox 页 toast 即此模式）；
- 页面级临时 UI 状态（输入框、选中项）留在组件 `useState`，不进全局 store；
- 持久化交给主进程（userData 下 JSON），renderer store 不做 localStorage —— 与现有全部模块一致。

---

## 6. 组件复用与视觉规范

**优先复用 `src/renderer/src/components/ui/`：**

| 组件 | 用法 |
| --- | --- |
| `Card` | 内容卡片：`<Card className="p-4">`；自带圆角/描边/毛玻璃/阴影令牌 |
| `Button` | `variant`: `primary`（主操作）/`subtle`（默认）/`ghost`；`size`: `sm/md/lg` |
| `Badge` | `tone`: `accent`/`positive`/`neutral`，用于状态标记（如「新材料」「断链」） |
| `Tip` | tooltip 包装（侧栏图标提示同款） |
| `AppToast` + `useToastStore` | 全局一次性提示（跨路由可见，4s 自动消失）：`useToastStore.getState().show(t(...))` |

**颜色只用令牌类，禁止硬编码色值**（`styles/tokens.css` + `styles/global.css` 的 `@theme`）：

- 表面：`bg-app` / `bg-surface-1` / `bg-surface-2` / `bg-elevated`；描边 `border-line` / `border-line-strong`；
- 文字：`text-primary` / `text-secondary` / `text-faint`；强调 `text-accent`、正向 `text-positive`、警示 `text-warning`、危险 `text-danger`；
- 圆角 `rounded-[var(--radius-md|lg|xl)]`；主渐变按钮自带 `--accent-gradient`。

**动效规范：**

- 页面过渡与常规交互 ≤ 240ms（现有多为 `duration-150`）；卡片/星星可用弹簧（framer-motion）；
- 无意义动画一律不加；3D（星罐）等重渲染只在页面可见时运行（监听 `document.visibilitychange`，见 `dashboard/components/star-jar.tsx`）；
- **reduced-motion**：`styles/global.css` 已在 `@media (prefers-reduced-motion: reduce)` 下把过渡/动画压到 0.01ms，并停掉极光背景漂移；新动效用 CSS transition/animation 即自动尊重，若用 JS 驱动（rAF/framer）需自行监听 `matchMedia('(prefers-reduced-motion: reduce)')` 并降级。

---

## 7. 测试

全部 vitest（`npm test`），测试文件按项目约定放 `test/`（组件测试命名 `<域>-page.test.tsx`）。`src/**/*.test.*` 也会被 vitest 收集（include 覆盖 src），且 **jest-dom 断言在 src 内测试同样可用**——matcher 由全局 `setupFiles: ['test/setup.ts']`（`@testing-library/jest-dom/vitest`）注入，与测试文件位置无关；测试统一放 `test/` 的约定是为了 tsconfig 拆分（`tsconfig.web` 排除 `src/**/*.test.*`，`tsconfig.test` 同时检查 `test/` 与 src 内测试）。脚手架生成的 `module.test.tsx` 位于 src 内，模板仍只用原生断言，遵循该约定。

### 7.1 纯函数 TDD

解析/计算/校验逻辑先写测试再实现（`test/weekset.test.ts`、`test/transcript-parse.test.ts` 是范本）：

```ts
it('解析 "front,back" 行并跳过空行', () => {
  expect(parseDeck('apple,苹果\n\nriver,河流\n')).toHaveLength(2)
})
```

### 7.2 组件 jsdom

```tsx
// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { initI18n } from '../src/renderer/src/lib/i18n'

beforeAll(() => initI18n('zh-CN')) // 组件测试统一 zh-CN

// window.aurora 用局部 stub（只实现页面消费的子集），见 test/toolbox-page.test.tsx
;(window as unknown as { aurora: unknown }).aurora = { wordCard: { list: vi.fn(async () => []) } }
```

依赖 IPC 的页面：`vi.fn` 桩 + 手动触发事件回调断言状态流转；store 用 `setState` 在 `beforeEach` 重置。

### 7.3 若触媒体/二进制：assets 门控

用到 ffmpeg/whisper 等本机资产的测试一律门控跳过（资产不入库）：

```ts
const hasBins = existsSync(join(process.cwd(), 'resources', 'bin', 'ffmpeg.exe'))
describe.skipIf(!hasBins)('WordCardService (real ffmpeg)', () => { … })
```

whisper 真实 IT 走 `npm run test:whisper`（`scripts/run-whisper-it.mjs`），默认套件内 skip。IPC 校验矩阵直接测 `bindXxx`（假 `IpcHandleLike`，参照 `test/ipc-bind.test.ts`）。

### 7.4 e2e（e2e/ + hermetic）

新增 spec 放 `e2e/<id>.spec.ts`，沿用既有 hermetic 模式：`_electron.launch({ args: ['out/main/index.js'], env })` + 全新 `AURORA_USER_DATA` 临时目录（`mkdtempSync`），避免持久设置串扰；结束 `rmSync`。打包态下 `AURORA_USER_DATA` 被忽略（`!app.isPackaged` 守卫），属预期。e2e 走真实 UI 点击，不用底层 API 绕过入口。

---

## 8. 打包注意

- **静态 import 即打包**：renderer/main/preload 的代码由 electron-vite 按静态 import 图打包进 `out/`；模块页面用 `lazy(async () => import('./<id>/page'))` 字面量路径，vite 会自动切 chunk。禁止动态拼接 import 路径，禁止运行时加载外部 JS（模块 = 仓库内代码）。
- **额外资源走 `resources/` + extraResources**：二进制/模型等非 JS 资产放 `resources/<子目录>`，由 electron-builder（Plan 5 T6 的 `electron-builder.yml`）`extraResources` 清单拷贝；运行时路径 resolve 惯例见 `src/main/services/bins.ts`：

```ts
// dev: <repo>/resources/...   packaged: <安装目录>/resources/...
const dir = app.isPackaged
  ? join(process.resourcesPath, 'bin')
  : join(app.getAppPath(), 'resources', 'bin')
```

- 原生模块与 worker 脚本（`tts-sherpa-worker.mjs` / `sherpa-asr-worker.mjs` / 共享 `wav16.mjs`）需 `asarUnpack`，否则 worker 无法从 asar 内运行；sherpa ASR 解码已在 worker 线程执行（`sherpa-asr.ts` 只是 worker 客户端），主进程主线程不再同步调用 sherpa 推理；
- 测试钩子（`AURORA_USER_DATA`、`AURORA_DIALOG_SAVE_PATH`、`AURORA_OPEN_FILE`）必须留在 `!app.isPackaged` 守卫内，打包态无效；
- 新模块若引入新的大资产，同步更新 `scripts/fetch-*` 与 README 的资产说明。

---

## 9. Walk-through：单词卡片模块（word-card）

> 纸面示例，不落地进仓库（避免引入未需求功能）。每一步标注生成/修改的文件路径。

### Step 0：脚手架

```bash
npm run gen:module word-card -- --title-zh 单词卡片 --title-en "Word Cards"
```

生成：

- `src/renderer/src/modules/word-card/manifest.ts`
- `src/renderer/src/modules/word-card/page.tsx`（占位页，令牌配色 + `t('word-card.title')` 标题）
- `src/renderer/src/modules/word-card/module.test.tsx`（jsdom 渲染冒烟）
- 修改：`registry.tsx`、`locales/zh-CN.ts`、`locales/en-US.ts`

### Step 1：manifest（启用 Dashboard 卡片）

`src/renderer/src/modules/word-card/manifest.ts`：

```ts
import type { ModuleManifest } from '../manifest'

export const manifest: ModuleManifest = {
  id: 'word-card',
  order: 7,
  route: '/word-card',
  icon: 'cards',
  titleKey: 'nav.word-card',
  descriptionKey: 'dashboard.cardWordCard'
}
```

### Step 2：登记图标

`src/renderer/src/modules/manifest.ts`：

```ts
export type IconName = /* … */ | 'cards'
```

`src/renderer/src/modules/icons.ts`：

```ts
import { Cards } from '@phosphor-icons/react'

export const moduleIcons: Record<IconName, Icon> = {
  // …
  cards: Cards
}
```

### Step 3：确认 registry（脚手架已插入）

`src/renderer/src/modules/registry.tsx`（diff 形态）：

```diff
 import type { ModuleManifest } from './manifest'
+// @gen-module:word-card
+import { manifest as wordCardManifest } from './word-card/manifest'

 export interface ModuleEntry {
@@
   {
     manifest: { id: 'settings', order: 6, route: '/settings', icon: 'gear-six', titleKey: 'nav.settings' },
     Page: lazy(async () => import('./settings/page'))
+  },
+  // @gen-module:word-card
+  {
+    manifest: wordCardManifest,
+    Page: lazy(async () => import('./word-card/page'))
   }
 ]
```

### Step 4：locale（两侧同步）

`src/renderer/src/locales/zh-CN.ts`（en-US 同构，别漏 `nav` 与 `dashboard`）：

```ts
    nav: {
      // …
      'word-card': '单词卡片'
    },
    dashboard: {
      // …
      cardWordCard: '翻卡记忆单词'
    },
    'word-card': {
      title: '单词卡片',
      deck: '词库',
      progress: '第 {{index}} / {{total}} 张',
      reveal: '翻面',
      next: '下一个',
      known: '已掌握',
      empty: '词库是空的，先导入一份单词表。'
    },
```

### Step 5：store

`src/renderer/src/state/word-card.ts`：

```ts
import { create } from 'zustand'
import type { WordCardEntry } from '@shared/word-card'

export interface WordCardState {
  cards: WordCardEntry[]
  index: number
  known: ReadonlySet<string>
  load(cards: WordCardEntry[]): void
  next(): void
  markKnown(): void
}

export const useWordCardStore = create<WordCardState>((set, get) => ({
  cards: [],
  index: 0,
  known: new Set(),
  load: (cards) => set({ cards, index: 0, known: new Set() }),
  next: () => {
    const { cards, index } = get()
    if (cards.length > 0) set({ index: (index + 1) % cards.length })
  },
  markKnown: () => {
    const current = get().cards[get().index]
    if (current !== undefined) set({ known: new Set(get().known).add(current.id) })
  }
}))
```

### Step 6：页面

`src/renderer/src/modules/word-card/page.tsx`（替换占位）：

```tsx
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/ui/button'
import { Card } from '../../components/ui/card'
import { useWordCardStore } from '../../state/word-card'
import { useToastStore } from '../../state/toast'

export default function WordCardPage(): React.JSX.Element {
  const { t } = useTranslation()
  const { cards, index, known, load, next, markKnown } = useWordCardStore()
  const [flipped, setFlipped] = useState(false)

  useEffect(() => {
    window.aurora.wordCard
      .list()
      .then(load)
      .catch(() => useToastStore.getState().show(t('word-card.empty')))
  }, [load, t])

  const current = cards[index]
  if (current === undefined) {
    return <p className="text-sm text-secondary">{t('word-card.empty')}</p>
  }
  return (
    <div data-testid="word-card-page" className="mx-auto flex w-full max-w-xl flex-col gap-4">
      <h2 className="text-sm font-semibold text-primary">{t('word-card.title')}</h2>
      <Card className="flex min-h-48 flex-col items-center justify-center gap-3 p-8 text-center">
        <span className="text-2xl font-semibold text-primary">
          {flipped ? current.back : current.front}
        </span>
        <span className="text-[11px] text-faint">
          {t('word-card.progress', { index: index + 1, total: cards.length })}
        </span>
      </Card>
      <div className="flex gap-2">
        <Button variant="primary" onClick={() => setFlipped((v) => !v)}>
          {t('word-card.reveal')}
        </Button>
        <Button disabled={known.has(current.id)} onClick={markKnown}>
          {t('word-card.known')}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setFlipped(false)
            next()
          }}
        >
          {t('word-card.next')}
        </Button>
      </div>
    </div>
  )
}
```

### Step 7：主进程服务 + IPC + preload

**共享类型** `src/shared/word-card.ts`（零 Node/DOM）：

```ts
export interface WordCardEntry {
  id: string
  front: string
  back: string
}

export interface WordCardImportResult {
  imported: number
  total: number
}

/** "front,back" 逐行解析（纯函数，主进程与测试共用） */
export function parseDeck(text: string): WordCardEntry[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.includes(','))
    .map((line, i) => {
      const at = line.indexOf(',')
      return { id: `word-${i + 1}`, front: line.slice(0, at).trim(), back: line.slice(at + 1).trim() }
    })
}
```

**通道与 API** `src/shared/ipc.ts`：

```ts
export const IPC = {
  // …
  wordCardList: 'mod:word-card:list',
  wordCardImport: 'mod:word-card:import'
} as const

export interface AuroraApi {
  // …
  wordCard: {
    list(): Promise<WordCardEntry[]>
    import(path: string): Promise<WordCardImportResult>
  }
}
```

**服务** `src/main/services/word-card.ts`：

```ts
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { parseDeck, type WordCardEntry, type WordCardImportResult } from '@shared/word-card'

export interface WordCardService {
  list(): Promise<WordCardEntry[]>
  importDeck(path: string): Promise<WordCardImportResult>
}

export function createWordCardService(file: string): WordCardService {
  return {
    async list() {
      if (!existsSync(file)) return []
      return JSON.parse(await readFile(file, 'utf8')) as WordCardEntry[]
    },
    async importDeck(path) {
      const entries = parseDeck(await readFile(path, 'utf8'))
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify(entries, null, 2), 'utf8')
      return { imported: entries.length, total: entries.length }
    }
  }
}
```

**IPC 注册** `src/main/ipc.ts`（`assertPath` 与后缀白名单同文件可用）：

```ts
export function bindWordCard(ipc: IpcHandleLike, svc: WordCardService): void {
  ipc.handle(IPC.wordCardList, () => svc.list())
  ipc.handle(IPC.wordCardImport, (_event, path) => {
    assertPath(path)
    if (extname(path).slice(1).toLowerCase() !== 'csv') throw new Error('unsupported file type')
    return svc.importDeck(path)
  })
}
```

**接线** `src/main/index.ts`（`whenReady` 内）：

```ts
bindWordCard(ipcMain, createWordCardService(join(auroraDir, 'word-card', 'deck.json')))
```

**preload 白名单** `src/preload/index.ts`：

```ts
  wordCard: {
    list: () => ipcRenderer.invoke(IPC.wordCardList),
    import: (path) => ipcRenderer.invoke(IPC.wordCardImport, path)
  }
```

### Step 8：测试

**纯函数** `test/word-card.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { parseDeck } from '../src/shared/word-card'

describe('parseDeck', () => {
  it('跳过空行与无逗号行', () => {
    expect(parseDeck('apple,苹果\n\nnoise\nriver,河流\n')).toEqual([
      { id: 'word-1', front: 'apple', back: '苹果' },
      { id: 'word-2', front: 'river', back: '河流' }
    ])
  })
})
```

**组件** `test/word-card-page.test.tsx`（jsdom + i18n + `window.aurora` 子集桩，模式同 `test/toolbox-page.test.tsx`）：

```tsx
// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { useWordCardStore } from '../src/renderer/src/state/word-card'
import WordCardPage from '../src/renderer/src/modules/word-card/page'

beforeAll(() => initI18n('zh-CN'))

describe('word-card page', () => {
  it('加载词库并渲染第一张卡', async () => {
    useWordCardStore.setState({ cards: [], index: 0, known: new Set() })
    ;(window as unknown as { aurora: unknown }).aurora = {
      wordCard: { list: vi.fn(async () => [{ id: 'w1', front: 'apple', back: '苹果' }]) }
    }
    render(<WordCardPage />)
    expect(await screen.findByText('apple')).toBeTruthy()
  })
})
```

**IPC 校验矩阵**：扩展 `test/ipc-bind.test.ts`（假 `IpcHandleLike`）：非存在路径抛 `invalid path`、非 csv 后缀抛 `unsupported file type`、正常路径走服务桩。

### Step 9：Dashboard 卡片与 e2e（可选）

- Dashboard 卡片随 `descriptionKey` + `dashboard.cardWordCard` 文案自动出现（§2.4），无需改 dashboard；
- e2e：`e2e/word-card.spec.ts`，hermetic（`AURORA_USER_DATA` 临时目录），走「侧栏进入 → 空态 → 翻卡」真实点击。

### Step 10：收尾检查清单

- [ ] `npm run typecheck` 三套 tsconfig 全绿
- [ ] `npm test`：i18n parity、registry、组件测试全绿
- [ ] `npm run dev` 手测：侧栏图标顺序、暗/亮主题、zh/en 切换
- [ ] 若触新资产：`resources/` + `scripts/fetch-*` + README + 打包清单同步（§8）
- [ ] 无 console 报错；IPC 失败路径有 toast/错误行（不静默）

---

## 10. 调试指引

- `npm run dev` 开 DevTools；主进程日志看终端；
- IPC 抛错在 renderer 是 rejected promise（`invoke` 的 error 只保留 message），页面要 `catch` 并 toast/错误行；
- `window.aurora` 缺失/方法 undefined：preload 没登记或没重启（preload 改动需重启 electron-vite）；
- locale 改了但界面没变：i18n 资源在启动时装配，改 locale 文件后需热重载/重启；
- 生成器锚点报错（`registry.tsx 结构不符` / `locale 缺少 … 命名空间锚点`）：说明目标文件被大改，按 §2.2/§4 的结构手工登记即可，脚本不猜测。
