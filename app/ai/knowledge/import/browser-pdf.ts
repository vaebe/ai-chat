import { HttpError } from '@/lib/http'
import { pdfPages, textOptions, maxPages, type PdfPage, type PdfParser } from './pdf.ts'
import { countDocumentChars } from './limits.ts'
import type { PDFDocumentLoadingTask } from 'pdfjs-dist'

export const browserPdf: PdfParser = {
  id: 'browser',
  async parse(input) {
    if (!('bytes' in input)) throw new HttpError(400, '浏览器解析需要 PDF 原件')
    const { getDocument, GlobalWorkerOptions, version, VerbosityLevel } = await import('pdfjs-dist')
    const root = new URL('/pdfjs/' + version + '/', location.origin).href
    GlobalWorkerOptions.workerSrc = root + 'pdf.worker.min.mjs'
    // PDF.js 默认从 window 推断地址。专用 Worker 没有 window，显式提供同源解析端口。
    const port = new Worker(GlobalWorkerOptions.workerSrc, { type: 'module' })
    const failed = new Promise<never>((_, reject) => {
      port.onerror = (event) => {
        event.preventDefault()
        reject(new HttpError(503, '无法加载 PDF 解析组件，请刷新页面后重试'))
      }
    })
    GlobalWorkerOptions.workerPort = port
    try {
      const task = getDocument({
        ...textOptions,
        data: input.bytes,
        cMapUrl: root + 'cmaps/',
        standardFontDataUrl: root + 'standard_fonts/',
        useWorkerFetch: true,
        verbosity: VerbosityLevel.ERRORS
      })
      return { status: 'ready', pages: await Promise.race([readPages(task), failed]) }
    } finally {
      port.terminate()
      if (GlobalWorkerOptions.workerPort === port) GlobalWorkerOptions.workerPort = null
    }
  }
}

export async function preparePdf(file: File, mode: import('./formats.ts').ParseMode, parser = browserPdf) {
  if (mode === 'cloud') return { parser: 'cloud' as const }
  const result = await parser.parse({ bytes: new Uint8Array(await file.arrayBuffer()) })
  if (result.status !== 'ready') throw new HttpError(400, '浏览器未完成 PDF 解析')
  if (mode === 'auto' && result.pages.some(({ text }) => !text.trim())) return { parser: 'cloud' as const }
  return { parser: 'browser' as const, pages: pdfPages(result.pages) }
}

// 保留空页，交给调用方决定是否需要 OCR。
export async function readPages(task: PDFDocumentLoadingTask): Promise<PdfPage[]> {
  try {
    const doc = await task.promise
    if (doc.numPages > maxPages) throw new HttpError(413, 'PDF 页数过多，请拆分文档')
    const pages: PdfPage[] = []
    let length = 0
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number)
      const content = await page.getTextContent()
      let text = ''
      for (const item of content.items) {
        if (!('str' in item)) continue
        const part = item.str + (item.hasEOL ? '\n' : '')
        length = countDocumentChars(part, length)
        text += part
      }
      pages.push({ text, page: number })
      page.cleanup()
    }
    return pages
  } catch (error) {
    if (error instanceof HttpError) throw error
    if (error instanceof Error && error.name === 'PasswordException') throw new HttpError(400, '请先解除 PDF 密码保护')
    throw new HttpError(400, 'PDF 解析失败，文件可能损坏，请重新导出')
  } finally {
    await task.destroy()
  }
}
