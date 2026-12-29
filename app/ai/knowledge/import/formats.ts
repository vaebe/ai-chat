import { HttpError } from '@/lib/http'
import type { Section } from './split.ts'
import { fileBytes, pdfBytes, textBytes } from './limits.ts'

export type ParseMode = 'browser' | 'cloud' | 'auto'
export type DocumentPlugin = {
  extension: string
  hint: string
  mime: string
  limit: number
  signature?: string
  output: 'text' | 'paragraphs' | 'pages'
  cloud?: boolean
  // 返回空值表示本次选择将原件交给云端解析。
  read: (file: File, mode: ParseMode) => Promise<string | Section[] | null>
}

const text: DocumentPlugin = {
  extension: '.txt',
  hint: 'UTF-8 TXT，最多 200 万字',
  mime: 'text/plain; charset=utf-8',
  limit: textBytes,
  output: 'text',
  async read(file) {
    const { decodeText } = await import('./split.ts')
    return decodeText(new Uint8Array(await file.arrayBuffer()))
  }
}

const markdown: DocumentPlugin = { ...text, extension: '.md', hint: 'UTF-8 Markdown，最多 200 万字' }

const pdf: DocumentPlugin = {
  extension: '.pdf',
  hint: 'PDF 最大 200 MiB、2,000 页、200 万字',
  mime: 'application/pdf',
  limit: pdfBytes,
  signature: '255044462d',
  output: 'pages',
  cloud: true,
  async read(file, mode) {
    const { preparePdf } = await import('./browser-pdf.ts')
    const result = await preparePdf(file, mode)
    if (result.parser === 'cloud') return null
    if (mode === 'auto' && result.needsRecognition.length) {
      if (result.needsRecognition.length === result.pageCount) return null
      const details = result.needsRecognition.map(({ page, reason }) => `第 ${page} 页（${reason}）`)
      throw new HttpError(400, 'PDF 需要按页识别，已停止导入。' + details.join('、'))
    }
    return result.pages
  }
}

const docx: DocumentPlugin = {
  extension: '.docx',
  hint: 'DOCX 最大 10 MiB、200 万字',
  mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  limit: fileBytes,
  signature: '504b0304',
  output: 'paragraphs',
  cloud: true,
  async read(file, mode) {
    if (mode === 'cloud') return null
    const { readDocx } = await import('./docx.ts')
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0)
        throw new HttpError(400, '不支持加密或旧版 Office 文档')
      return readDocx(bytes)
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(400, 'DOCX 文件损坏或格式不正确，请重新导出')
    }
  }
}

export const plugins: DocumentPlugin[] = [text, markdown, pdf, docx]
export const acceptedFiles = plugins.map((p) => p.extension).join(',')
export function findPlugin(name: string) {
  return plugins.find((plugin) => name.toLowerCase().endsWith(plugin.extension))
}
export function pluginFor(name: string) {
  const plugin = findPlugin(name)
  if (!plugin) throw new HttpError(400, '请选择支持的格式（' + acceptedFiles + '）')
  return plugin
}

// 所有文件都直传。文件格式决定大小上限。
export function validateUpload(name: string, size: number) {
  if (!size) throw new HttpError(400, '文件为空，请重新选择')
  const plugin = pluginFor(name)
  const text = plugin.output === 'text'
  if (size > plugin.limit) {
    const label = plugin.extension.slice(1).toUpperCase()
    throw new HttpError(413, text ? '文本须在 200 万字以内' : label + ' 文件最大 ' + plugin.limit / 1048576 + ' MiB')
  }
  return { maxBytes: plugin.limit }
}
