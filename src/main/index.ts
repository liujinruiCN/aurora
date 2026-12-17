import { app, BrowserWindow, dialog, ipcMain, session } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import { bindApp, bindDialog, bindMedia, bindSettings } from './ipc'
import { resolveBinsDir } from './services/bins'
import { createMediaService } from './services/media'
import { createSettingsService } from './services/settings'

// Dev/e2e only: let unpackaged runs point userData at a disposable temp dir (hermetic settings).
// Packaged builds deliberately ignore the variable so a stray env cannot redirect user data.
if (!app.isPackaged && process.env['AURORA_USER_DATA']) {
  app.setPath('userData', process.env['AURORA_USER_DATA'])
}

const isDev = !!process.env['ELECTRON_RENDERER_URL']

function createWindow(): BrowserWindow {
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
  return win
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.whenReady().then(() => {
    const settings = createSettingsService(join(app.getPath('userData'), 'aurora'))
    bindSettings(ipcMain, settings)
    bindApp(ipcMain, {
      name: 'Aurora',
      version: app.getVersion(),
      platform: process.platform,
      isDev
    })
    const binsDir = resolveBinsDir(app.isPackaged, app.getAppPath(), process.resourcesPath)
    bindMedia(ipcMain, createMediaService(binsDir))
    bindDialog(ipcMain, dialog)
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
