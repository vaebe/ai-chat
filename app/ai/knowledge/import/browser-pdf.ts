import { HttpError } from '@/lib/http'
import { pdfPageSequence, textOptions, maxPages, type PdfPage, type PdfParser } from './pdf.ts'
import { countDocumentChars } from './limits.ts'
import { graphicsCovered, WorkerCanvasFactory } from './pdf-layout.ts'
import type { PDFDocumentLoadingTask } from 'pdfjs-dist'

export const browserPdf = {
  id: 'browser',
  async parse(input) {
    if (!('bytes' in input)) throw new HttpError(400, '浏览器解析需要 PDF 原件')
    const { getDocument, GlobalWorkerOptions, OPS, version, VerbosityLevel } = await import('pdfjs-dist')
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
        CanvasFactory: typeof OffscreenCanvas === 'function' ? WorkerCanvasFactory : undefined,
        cMapUrl: root + 'cmaps/',
        standardFontDataUrl: root + 'standard_fonts/',
        useWorkerFetch: true,
        verbosity: VerbosityLevel.ERRORS
      })
      return { status: 'ready', ...(await Promise.race([readPages(task, OPS), failed])) }
    } finally {
      port.terminate()
      if (GlobalWorkerOptions.workerPort === port) GlobalWorkerOptions.workerPort = null
    }
  }
} satisfies PdfParser

export async function preparePdf(file: File, mode: import('./formats.ts').ParseMode, parser = browserPdf) {
  if (mode === 'cloud') return { parser: 'cloud' as const }
  const result = await parser.parse({ bytes: new Uint8Array(await file.arrayBuffer()) })
  const { pageCount, needsRecognition } = result
  const pages = pdfPageSequence(result.pages, pageCount)
  return { parser: 'browser' as const, pageCount, pages, needsRecognition }
}

// 每页都占原位，待识别原因只留在浏览器。
export async function readPages(task: PDFDocumentLoadingTask, OPS: typeof import('pdfjs-dist').OPS) {
  try {
    const doc = await task.promise
    if (!Number.isSafeInteger(doc.numPages) || doc.numPages < 1)
      throw new HttpError(400, '无法确认 PDF 页序，请重新导出')
    if (doc.numPages > maxPages) throw new HttpError(413, 'PDF 页数过多，请拆分文档')
    const pages: PdfPage[] = []
    const needsRecognition: { page: number; reason: string }[] = []
    // 变换坐标、保存图形状态等指令本身不会在纸上留下内容。
    const textPaint = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText])
    const graphics = new Set([
      OPS.constructPath,
      OPS.rawFillPath,
      OPS.shadingFill,
      OPS.paintImageMaskXObject,
      OPS.paintImageMaskXObjectGroup,
      OPS.paintImageMaskXObjectRepeat,
      OPS.paintImageXObject,
      OPS.paintImageXObjectRepeat,
      OPS.paintInlineImageXObject,
      OPS.paintInlineImageXObjectGroup,
      OPS.paintSolidColorImageMask
    ])
    let length = 0
    for (let number = 1; number <= doc.numPages; number++) {
      // 先定位原页。页树损坏时无法安全映射，只有拿到页面后的内容读取失败才可单页兜底。
      const page = await doc.getPage(number).catch(() => {
        throw new HttpError(400, '无法确认 PDF 第 ' + number + ' 页的页序，请重新导出')
      })
      try {
        const content = await page.getTextContent()
        let text = ''
        for (const item of content.items) {
          if (!('str' in item)) continue
          const part = item.str + (item.hasEOL ? '\n' : '')
          length = countDocumentChars(part, length)
          text += part
        }
        const { fnArray } = await page.getOperatorList()
        const hasGraphics = fnArray.some((op) => graphics.has(op))
        if (hasBrokenText(text)) {
          needsRecognition.push({ page: number, reason: '文字层含乱码' })
          text = ''
        } else if (!text.trim()) {
          text = ''
          const painted = hasGraphics || fnArray.some((op) => textPaint.has(op))
          if (painted && !(await graphicsCovered(doc, page, content)))
            needsRecognition.push({ page: number, reason: '页面有绘制内容，未提取到文字' })
        } else if (
          hasGraphics &&
          !(await graphicsCovered(doc, page, content, (index) => !textPaint.has(fnArray[index])))
        )
          needsRecognition.push({ page: number, reason: '存在未提取的图文' })
        pages.push({ text, page: number })
      } catch (error) {
        if (error instanceof HttpError || (error instanceof Error && error.name === 'PasswordException')) throw error
        needsRecognition.push({ page: number, reason: '页面读取失败' })
        pages.push({ page: number, text: '' })
      } finally {
        page.cleanup()
      }
    }
    return { pageCount: doc.numPages, pages, needsRecognition }
  } catch (error) {
    if (error instanceof HttpError) throw error
    if (error instanceof Error && error.name === 'PasswordException') throw new HttpError(400, '请先解除 PDF 密码保护')
    throw new HttpError(400, 'PDF 解析失败，文件可能损坏，请重新导出')
  } finally {
    await task.destroy()
  }
}

function hasBrokenText(text: string) {
  // 普通换行和制表符、正文中偶尔出现的私用区图标不当作乱码。
  return (
    !text.isWellFormed() ||
    /(?!\s)\p{Cc}/u.test(text) ||
    /[\uFFFD\p{Co}]\s*[\uFFFD\p{Co}]/u.test(text) ||
    /^[\uFFFD\p{Co}]$/u.test(text.trim())
  )
}
