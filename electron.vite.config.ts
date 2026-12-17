import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

const shared = resolve(__dirname, 'src/shared')

// Production loads via loadFile(file://), where webRequest.onHeadersReceived never runs,
// so the CSP must be baked into the built HTML. Dev stays untouched (Vite HMR needs inline script/ws).
const prodCspPlugin = (): Plugin => ({
  name: 'aurora-prod-csp',
  apply: 'build',
  transformIndexHtml(html) {
    const meta =
      '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data:; font-src \'self\' data:; connect-src \'self\'; media-src \'self\' aurora-media:">'
    return html.replace('<head>', `<head>\n    ${meta}`)
  }
})

// Plan 4 T6 / Plan 5 T5：sherpa worker（TTS/ASR）与共享 wav 解析模块以原始文件
// emit 到 out/main/（主进程包旁边），让同目录相对路径 / `import.meta.url`（CJS 下
// 由 rolldown polyfill 为 __filename）在开发与构建产物中解析到同一位置。
// worker 不经打包，自身用 createRequire 从项目 node_modules 解析 sherpa-onnx-node；
// sherpa-asr-worker.mjs 相对 import ./wav16.mjs，故共享模块必须一并 emit。
const SHERPA_WORKER_ASSETS = [
  'tts-sherpa-worker.mjs',
  'sherpa-asr-worker.mjs',
  'wav16.mjs'
] as const

const sherpaWorkerPlugin = (): Plugin => {
  const providersDir = resolve(__dirname, 'src/main/services/providers')
  return {
    name: 'aurora-sherpa-workers',
    buildStart() {
      for (const file of SHERPA_WORKER_ASSETS) {
        this.emitFile({
          type: 'asset',
          fileName: file,
          source: readFileSync(resolve(providersDir, file))
        })
      }
    }
  }
}

export default defineConfig({
  main: {
    plugins: [sherpaWorkerPlugin()],
    resolve: { alias: { '@shared': shared } }
  },
  preload: { resolve: { alias: { '@shared': shared } } },
  renderer: {
    resolve: {
      alias: {
        '@shared': shared,
        '@renderer': resolve(__dirname, 'src/renderer/src')
      }
    },
    plugins: [react(), tailwindcss(), prodCspPlugin()]
  }
})
