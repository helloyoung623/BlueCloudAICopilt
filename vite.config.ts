import { ATTACHMENT_CARD_ICON_NAMES } from "./src/app/components/attachment-file-icon";
import { defineConfig } from 'vite'
import path from 'path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { instrumentMaterialPdf } from './scripts/instrument-material-pdf.mjs'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

export default defineConfig({
  // Fresh cache dir; Vite writes here directly without bulk-deleting an old deps folder.
  cacheDir: 'node_modules/.vite-local-preview',
  optimizeDeps: { include: ['jszip', 'yet-another-react-lightbox', 'yet-another-react-lightbox/plugins/inline', 'yet-another-react-lightbox/plugins/thumbnails', 'yet-another-react-lightbox/plugins/zoom'] },
  plugins: [
    // The React and Tailwind plugins are both required for Make, even if
    // Tailwind is not being actively used – do not remove them
    react(),
    previewFrames(),
    boundedMaterialPdf(),
    tailwindcss(),
  ],
  worker: { plugins: () => [boundedMaterialPdf()] },
  resolve: {
    alias: {
      // Alias @ to the src directory
      '@': path.resolve(__dirname, './src'),
    },
  },

  // File types to support raw imports. Never add .css, .tsx, or .ts files to this.
  assetsInclude: ['**/*.svg', '**/*.csv'],

  // Allow the cloud preview reverse-proxy host to reach the dev server.
  // Cloud sandbox injects PORT (e.g. 3000) and requires 0.0.0.0 binding;
  // local dev (no PORT) keeps the original 127.0.0.1:5173 behavior.
  server: {
    host: process.env.PORT ? '0.0.0.0' : '127.0.0.1',
    port: Number(process.env.PORT) || 5173,
    allowedHosts: true,
  },
  preview: {
    host: process.env.PORT ? '0.0.0.0' : '127.0.0.1',
    port: Number(process.env.PORT) || 4173,
    allowedHosts: true,
  },
})

// Each sandbox has an opaque origin. Bundle its entire module graph locally so
// it needs neither same-origin privileges nor network access at render time.
function previewFrames(): import('vite').Plugin {
  const notices = new Map<string, string>()
  let production = false
  const renderers: Record<string, string> = {
    image: 'const renderer = undefined',
    pdf: 'import renderer from "@file-viewer/renderer-pdf"',
    docx: 'import renderer from "@file-viewer/renderer-word"',
    xlsx: 'import renderer from "@file-viewer/renderer-spreadsheet"',
    pptx: 'import { pptxRenderer as renderer } from "@file-viewer/renderer-pptx"',
    email: 'import renderer from "@file-viewer/renderer-email"',
  }
  return {
    name: 'private-preview',
    configResolved(config) { production = config.command === 'build' },
    generateBundle() {
      const source = [...notices].sort(([a], [b]) => a.localeCompare(b))
        .map(([name, text]) => name + '\n' + text).join('\n\n')
      if (source) this.emitFile({ type: 'asset', fileName: 'preview-licenses.txt', source })
    },
    resolveId(id) {
      if (id === 'virtual:preview/manifest' || (id.startsWith('virtual:preview/') && Object.prototype.hasOwnProperty.call(renderers, id.split('/')[1]))) return '\0' + id
    },
    async load(id) {
      if (!id.startsWith('\0virtual:preview/')) return
      const format = id.split('/')[1]
      if (format === 'manifest') {
        if (!production) return 'export default {}'
        const kinds = Object.keys(renderers)
        // Include only hashed public source URLs in the authenticated entry.
        // No renderer source or network request is introduced on startup.
        return kinds.map(kind => `import {url as ${kind}} from "virtual:preview/${kind}";`).join('') + `export default {${kinds.join(',')}};`
      }
      const { build } = await import('esbuild')
      const { readFileSync, readdirSync } = await import('node:fs')
      const { createRequire } = await import('node:module')
      const resolve = createRequire(import.meta.url).resolve
      const read = (file: string) => readFileSync(file, 'utf8')
      function collect(dir: string, label: string) {
        for (const name of readdirSync(dir)) {
          if (/^(?:licen[cs]e|notice|copying|third_party_notices|(?:worker|model)\.THIRD_PARTY_LICENSES)/i.test(name)) {
            notices.set(label + '/' + name, read(path.join(dir, name)))
          }
        }
      }
      let worker = ''
      let assets: Record<string, string> | undefined
      if (format === 'pptx') {
        worker = read(createRequire(resolve('@file-viewer/renderer-pptx')).resolve('@file-viewer/pptx/worker/pptx.worker.js'))
      } else if (format === 'xlsx') {
        worker = read(path.join(path.dirname(resolve('@file-viewer/renderer-spreadsheet')), 'worker/sheet.worker.js'))
      } else if (format === 'pdf') {
        const root = path.join(path.dirname(resolve('@file-viewer/renderer-pdf')), 'vendor/pdfjs')
        collect(root, 'PDF.js')
        assets = {}
        for (const dir of ['cmaps', 'standard_fonts', 'wasm']) {
          collect(path.join(root, dir), 'PDF.js/' + dir)
          for (const name of readdirSync(path.join(root, dir))) {
            if (!name.startsWith('LICENSE')) assets[dir + '/' + name] = readFileSync(path.join(root, dir, name)).toString('base64')
          }
        }
      }
      const emailIcons = format === "email" ? Object.fromEntries(ATTACHMENT_CARD_ICON_NAMES
        .map(name => ["/assets/" + name, readFileSync(path.resolve(__dirname, "public/assets", name), "utf8")])) : undefined
      // Use exactly the native PPT renderer package already installed. It is
      // only imported into the isolated PPTX bundle for on-demand thumbnails.
      const pptxNative = format === "pptx"
        ? `import * as pptxNative from ${JSON.stringify(createRequire(resolve("@file-viewer/renderer-pptx")).resolve("@file-viewer/pptx"))};`
        : "const pptxNative = undefined;";
      const pptxNumberFont = format === "pptx" ? readFileSync(path.resolve(__dirname, "public/fonts/TCloudNumber-Regular.woff2")).toString("base64") : undefined;
      const result = await build({
        stdin: { contents: `${renderers[format]}; ${pptxNative} import { mount } from "./src/app/preview/frame"; mount(renderer, ${JSON.stringify(worker)}, ${JSON.stringify(assets)}, ${JSON.stringify(emailIcons)}, pptxNative, ${JSON.stringify(pptxNumberFont)});`, resolveDir: __dirname },
        bundle: true, metafile: true, write: false, minify: true, format: 'esm', jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"production"' },
      })
      const roots = new Set([path.resolve('node_modules/yet-another-react-lightbox')])
      for (const file of Object.keys(result.metafile.inputs)) {
        const root = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0]
        if (root) roots.add(root)
      }
      for (const root of roots) {
        const label = root.split('node_modules/').pop()!
        collect(root, label)
        if (label === '@file-viewer/pptx' || label === '@file-viewer/renderer-spreadsheet') collect(path.join(root, 'dist'), label)
        if (label === '@file-viewer/renderer-email') notices.set(label + '/dist/MSG-NOTICES.txt', read(path.join(root, 'dist/MSG-NOTICES.txt')))
      }
      this.addWatchFile(path.resolve(__dirname, 'src/app/preview/frame.tsx'))
      this.addWatchFile(path.resolve(__dirname, 'src/app/preview/ppt-navigation.tsx'))
      this.addWatchFile(path.resolve(__dirname, 'src/app/components/ppt-slide-thumb.tsx'))
      if (production) {
        // Same isolated renderer source, now fetched as an abortable static asset.
        const ref = this.emitFile({ type: 'asset', name: `preview-renderer-${format}.js`, source: result.outputFiles[0].text })
        return `export const url = import.meta.ROLLUP_FILE_URL_${ref}; export default "";`
      }
      return 'export const url = undefined; export default ' + JSON.stringify(result.outputFiles[0].text)
    },
  }
}

// Separate virtual module, so only the bounded text-reading worker is instrumented.
function boundedMaterialPdf(): import('vite').Plugin {
  const id='virtual:bounded-material-pdf';
  return {
    name:'bounded-material-pdf',
    enforce:'pre',
    resolveId(source) { if(source===id) return '\0'+id; },
    load(source) {
      if(source!=='\0'+id) return;
      const worker=createRequire(import.meta.url).resolve('pdfjs-dist/build/pdf.worker.mjs');
      return instrumentMaterialPdf(readFileSync(worker,'utf8'),path.resolve(__dirname,'src/app/chat/pdf-material-budget.mjs'));
    },
  };
}
