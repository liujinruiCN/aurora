import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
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
    plugins: [react(), tailwindcss(), prodCspPlugin()]
  }
})
