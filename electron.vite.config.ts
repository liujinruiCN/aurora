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

// Plan 4 T6：sherpa TTS worker 以原始文件 emit 到 out/main/（主进程包旁边），
// 让 `new URL('tts-sherpa-worker.mjs', import.meta.url)`（CJS 下由 rolldown
// polyfill 为 __filename）在开发与构建产物中解析到同一位置。worker 不经打包，
// 自身用 createRequire 从项目 node_modules 解析 sherpa-onnx-node。
const sherpaWorkerPlugin = (): Plugin => {
  const workerFile = resolve(__dirname, 'src/main/services/providers/tts-sherpa-worker.mjs')
  return {
    name: 'aurora-sherpa-tts-worker',
    buildStart() {
      this.emitFile({
        type: 'asset',
        fileName: 'tts-sherpa-worker.mjs',
        source: readFileSync(workerFile)
      })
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
