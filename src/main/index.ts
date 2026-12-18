import { app, BrowserWindow, dialog, ipcMain, protocol, session, shell } from 'electron'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import { fromMediaUrl } from '@shared/media-url'
import {
  bindApp,
  bindAppPaths,
  bindCache,
  bindDialog,
  bindDialogSave,
  bindFiles,
  bindLibraryQueries,
  bindLibraryUpdate,
  bindMedia,
  bindModels,
  bindPractice,
  bindRecognition,
  bindRecognitionReveal,
  bindSettings,
  bindSettingsMigrate,
  bindStats,
  bindToolbox,
  bindTts,
  bindWeek,
  bindWindow
} from './ipc'
import { resolveBinsDir, whisperBinPath } from './services/bins'
import { createCacheService } from './services/cache'
import { deriveDataPaths } from './services/data-root'
import { createLibraryService } from './services/library'
import { createMediaService } from './services/media'
import { resolveStorageDirs } from './services/migrate'
import { createModelManager } from './services/models'
import { createPracticeService } from './services/practice'
import { createOcrProvider } from './services/providers/ocr'
import { createSherpaAsrProvider } from './services/providers/sherpa-asr'
import { createSherpaDiarizer } from './services/providers/sherpa-diarize'
import { createTextProvider } from './services/providers/text'
import { createSapiProvider } from './services/providers/tts-sapi'
import { createSherpaProvider } from './services/providers/tts-sherpa'
import { createWhisperProvider } from './services/providers/whisper-cli'
import { createRecognitionService } from './services/recognition'
import { seedModels } from './services/seeder'
import { createSettingsService } from './services/settings'
import { createStatsService } from './services/stats'
import { createToolboxService } from './services/toolbox'
import { createTtsService } from './services/tts'
import { createWeekService } from './services/week'

const MEDIA_SCHEME = 'aurora-media'

// dev 页面来自 http 源，file:// 媒体子资源会被 Chromium 拦截（Not allowed to load local
// resource），因此媒体统一走自定义特权 scheme；必须在 app ready 之前注册。
protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
])

// Dev/e2e only: let unpackaged runs point userData at a disposable temp dir (hermetic settings).
// Packaged builds deliberately ignore the variable so a stray env cannot redirect user data.
if (!app.isPackaged && process.env['AURORA_USER_DATA']) {
  app.setPath('userData', process.env['AURORA_USER_DATA'])
}

const isDev = !!process.env['ELECTRON_RENDERER_URL']

/** 窗口/任务栏图标（Plan 6 T1）：打包态来自 extraResources/branding，dev 读仓库 resources/branding。
 *  文件缺失时返回 undefined（不阻塞启动，回退 Electron 默认行为）。 */
function resolveBrandIcon(isPackaged: boolean, appPath: string, resourcesPath: string): string | undefined {
  const iconPath = isPackaged
    ? join(resourcesPath, 'branding', 'app-icon.png')
    : join(appPath, 'resources', 'branding', 'app-icon.png')
  return existsSync(iconPath) ? iconPath : undefined
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    show: false,
    backgroundColor: '#0B0C12',
    icon: resolveBrandIcon(app.isPackaged, app.getAppPath(), process.resourcesPath),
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
  return win
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.whenReady().then(async () => {
    // Plan 7 T1（Rulings V1+V2）：数据根经 <userData>/aurora/data-root.json 指针解析，
    // 一切持久化路径（settings/模型/导出/记录库/practice/缓存）以 dataRoot 为基；
    // AURORA_USER_DATA（dev/e2e）只重定向 userData，默认根随之派生，钩子语义不变。
    // 指针损坏或目标缺失时 deriveDataPaths 回退默认根并 console.warn。
    const {
      defaultRoot,
      dataRoot,
      cacheDir,
      modelsDir: defaultModelsDir,
      exportsDir: defaultExportsDir,
      libraryDir
    } = deriveDataPaths(app.getPath('userData'))
    const settings = createSettingsService(dataRoot)
    bindSettings(ipcMain, settings, {
      // Plan 6 T9：settings patch 后广播完整 settings（渲染层 store 同步、
      // e2e 直接 patch onboardingDone 亦能让向导遮罩自动卸载）
      broadcast: (channel, payload) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(channel, payload)
        }
      }
    })
    // Plan 6 T6（Ruling U2）：启动即解析 settings.storage 的目录覆盖（迁移写入、重启生效），
    // 后续播种/模型管理/识别/TTS/路径卡全部共用这一份解析结果。
    const initialSettings = await settings.get()
    const { modelsDir, exportsDir } = resolveStorageDirs(initialSettings.storage, {
      // dev 直接读仓库 resources/models；打包态用 dataRoot 模型目录（可被迁移覆盖）
      modelsDir: app.isPackaged ? defaultModelsDir : join(app.getAppPath(), 'resources', 'models'),
      exportsDir: defaultExportsDir
    })
    bindSettingsMigrate(ipcMain, {
      settings,
      dialog,
      currentDirs: { models: modelsDir, exports: exportsDir },
      // Plan 7 T2（Ruling V1/V2）：kind='dataRoot' 整根迁移——源为当前数据根，
      // 指针固定在默认根 <userData>/aurora/data-root.json，旧缓存取原 <userData>/cache；
      // 复制（含旧缓存并入）全部成功后才写指针，重启后 deriveDataPaths 解析到新根。
      dataRoot: {
        currentRoot: dataRoot,
        defaultRoot,
        legacyCacheDir: join(app.getPath('userData'), 'cache')
      }
    })
    const practice = createPracticeService(dataRoot)
    bindPractice(ipcMain, practice)
    bindApp(ipcMain, {
      name: 'Aurora',
      version: app.getVersion(),
      platform: process.platform,
      isDev
    })
    // 标题栏按钮主题适配（Plan 6 T2）：渲染层 applyTheme 切换主题后同步原生覆盖层配色
    bindWindow(ipcMain, { windows: () => BrowserWindow.getAllWindows() })
    const binsDir = resolveBinsDir(app.isPackaged, app.getAppPath(), process.resourcesPath)
    bindMedia(ipcMain, createMediaService(binsDir))
    bindFiles(ipcMain, (path, encoding) => readFile(path, encoding))
    bindDialog(ipcMain, dialog)
    bindDialogSave(ipcMain, {
      isPackaged: app.isPackaged,
      testPath: process.env['AURORA_DIALOG_SAVE_PATH'],
      dialog,
      writeText: (path, content) => writeFile(path, content, 'utf8')
    })

    // 材料库/识别管线（单实例：索引缓存进程内共享，T6/T9 复用同一 library）
    // 缓存统计/清理（Plan 6 T7 / Ruling U3）：复用 TTS/识别服务写入的同一
    // cacheDir；统计与清理范围固定为 tts/recognition 两子目录（不触碰模型/导出/库）。
    // Plan 7 T1（Ruling V1）：cacheDir 归属数据根 <dataRoot>/cache，随数据根迁移。
    bindCache(ipcMain, createCacheService({ cacheDir }))
    // 首次启动播种（Plan 5 T4，阻断项 I2）：打包态把 extraResources/models-seed
    // 随包资产 copy-if-missing 到 userData 模型目录（不覆盖用户资产、marker 后尊重删除）；
    // dev 直接用 resources/models 无需播种。await 在模型消费者（模型管理/识别/TTS）
    // 创建之前，保证首启模型探测可见种子；本地同盘拷贝（whisper+OCR ≈150MB）耗时可接受。
    if (app.isPackaged) {
      const seed = await seedModels({
        seedDir: join(process.resourcesPath, 'models-seed'),
        modelsDir
      })
      if (seed.error !== undefined) {
        // best-effort：播种失败不阻塞启动（功能页各自提示模型缺失）
        console.warn(`[aurora] model seeding failed: ${seed.error}`)
      } else if (seed.seeded.length > 0) {
        console.info(`[aurora] seeded ${seed.seeded.length} model file(s) on first run`)
      }
    }
    // 记录库目录由 boot 推导（<dataRoot>/library），迁移后随数据根走
    const library = createLibraryService(libraryDir)
    bindLibraryUpdate(ipcMain, library)
    // 记录页（T9）：list/getTranscript/setCategory/removeRecord/sourceStatus/revealSource
    bindLibraryQueries(ipcMain, { library, shell })
    // 学习活动聚合（Plan 4 T1）：仪表盘/日历/星罐共用 activity:summary
    bindStats(ipcMain, createStatsService({ library, practice }))
    // 每周抽题（Plan 4 T2）：library/weekly.json（同周幂等，重抽覆盖）
    bindWeek(ipcMain, createWeekService({ library, file: join(libraryDir, 'weekly.json') }))
    // 模型管理（T7）：list 供识别页提示；download/import/remove 供设置页，
    // 下载进度经 models:progress 广播到所有窗口。
    bindModels(ipcMain, createModelManager(modelsDir), {
      dialog,
      broadcast: (channel, payload) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(channel, payload)
        }
      }
    })
    // 存储设置（T7）：三目录 + 白名单目录打开（模型目录可能尚未创建，打开前补建）
    // Plan 7 T1：userDataDir 修正为解析后的数据根（此前误显示 Electron userData）；
    // openDir 白名单由 Object.values(paths) 派生，自动包含 resolved 路径。
    bindAppPaths(ipcMain, {
      paths: { modelsDir, exportsDir, userDataDir: dataRoot },
      shell,
      mkdir: async (path) => {
        await mkdir(path, { recursive: true })
      }
    })
    const recognition = createRecognitionService({
      providers: {
        'whisper-base': createWhisperProvider({
          binPath: whisperBinPath(binsDir),
          modelPath: join(modelsDir, 'ggml-base.bin'),
          tmpDir: join(cacheDir, 'whisper')
        }),
        // sherpa 质量引擎（T8）：恒注册，supports() 以模型目录激活判定
        // （*.onnx + tokens.txt）；缺失时 engines() 报 available:false + 原因。
        sensevoice: createSherpaAsrProvider({ engineId: 'sensevoice', modelsDir }),
        'paraformer-zh': createSherpaAsrProvider({ engineId: 'paraformer-zh', modelsDir }),
        text: createTextProvider(),
        ocr: createOcrProvider({ tessdataDir: join(modelsDir, 'tessdata') })
      },
      library,
      exportsDir,
      tmpDir: join(cacheDir, 'recognition'),
      ffmpegBin: join(binsDir, 'ffmpeg.exe'),
      // 说话人分离（Plan 6 T4，Ruling U4）：stt 成功后可选步骤；模型缺失时
      // availability=false（engines payload），任务静默跳过、不影响识别。
      diarizer: createSherpaDiarizer({ modelsDir }),
      emit: (event) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(IPC.recognitionEvent, event)
        }
      }
    })
    bindRecognition(ipcMain, { service: recognition })
    // 结果面板输出定位（T8）：recognition:revealOutputs → shell.showItemInFolder
    bindRecognitionReveal(ipcMain, shell)
    // TTS 合成闭环（Plan 3 T6）：sherpa 优先（模型目录就绪才激活）→ SAPI 保底；
    // wav 落在 cache/tts/<sha256>.wav，合成后经 library 注册为 'tts' 材料。
    const ffprobeBin = join(binsDir, 'ffprobe.exe')
    bindTts(ipcMain, {
      service: createTtsService({
        modelsDir,
        tmpDir: join(cacheDir, 'tts'),
        ffprobeBin,
        sapi: createSapiProvider({ ffprobeBin }),
        sherpa: createSherpaProvider({ modelsDir, ffprobeBin })
      }),
      library
    })
    // 媒体工具箱（Plan 5 T1）：convert / extract / trim / loudnorm；
    // 输出落 <源目录>/aurora-toolbox/，进度与结果经 toolbox:progress 广播。
    bindToolbox(ipcMain, {
      service: createToolboxService({
        ffmpegBin: join(binsDir, 'ffmpeg.exe'),
        ffprobeBin
      }),
      broadcast: (channel, payload) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send(channel, payload)
        }
      },
      shell
    })
    // 自定义媒体协议：aurora-media://file/<encodeURIComponent(path)> → 本地文件。
    // 测试/热重启下可能已注册，守卫后静默跳过。
    try {
      if (!protocol.isProtocolRegistered?.(MEDIA_SCHEME)) {
        protocol.registerFileProtocol(MEDIA_SCHEME, (request, callback) => {
          callback({ path: fromMediaUrl(request.url) })
        })
      }
    } catch {
      // 注册失败不阻塞启动（媒体加载会以常规 load error 呈现）
    }
    if (!isDev) {
      session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
        cb({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; media-src 'self' aurora-media:"
            ]
          }
        })
      })
    }
    const win = createWindow()
    // Dev/e2e only: open a media file passed via env once the renderer is ready.
    const openFile = process.env['AURORA_OPEN_FILE']
    if (!app.isPackaged && openFile && existsSync(openFile)) {
      win.webContents.once('did-finish-load', () => win.webContents.send(IPC.appOpenFile, openFile))
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
