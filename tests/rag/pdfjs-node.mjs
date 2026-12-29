import { createRequire, registerHooks } from 'node:module'
import { dirname } from 'node:path'
import { getDocument as openDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
export * from 'pdfjs-dist/legacy/build/pdf.mjs'

// 仅替换浏览器专用的 Worker 端口和同源资源地址，仍由 PDF.js 读取实际文件。
export const GlobalWorkerOptions = {}
const assets = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
export function getDocument(options) {
  return openDocument({
    ...options,
    cMapUrl: assets + '/cmaps/',
    standardFontDataUrl: assets + '/standard_fonts/',
    useWorkerFetch: false
  })
}
export function useNodePdf(t) {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'pdfjs-dist') return { shortCircuit: true, url: import.meta.url }
      return next(name, context)
    }
  })
  globalThis.location = new URL('https://offline.invalid')
  globalThis.Worker = class {
    terminate() {}
  }
  t.after(() => {
    hooks.deregister()
    delete globalThis.location
    delete globalThis.Worker
  })
}
