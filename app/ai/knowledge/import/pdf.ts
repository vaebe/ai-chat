import { HttpError } from '@/lib/http'
import { countDocumentChars } from './limits.ts'

export type PdfPage = { page: number; text: string }
export type PdfSelection = { pageCount: number; pages: number[] }
export type PdfInspection = {
  pageCount: number
  pages: PdfPage[]
  needsRecognition: { page: number; reason: string }[]
}
export type PdfResult =
  { status: 'ready'; pages: PdfPage[]; credits?: number | null } | { status: 'pending'; jobId: string }
export type PdfInput = { bytes: Uint8Array; pageCount?: number; name?: string } | { jobId: string }
export interface PdfParser {
  id: string
  parse(input: PdfInput): Promise<PdfResult>
}

export const cloudSourceLabels = { site: '站点', personal: '个人' }
export type CloudSource = keyof typeof cloudSourceLabels
export interface CloudPdfParser extends PdfParser {
  label: string
  source: CloudSource
  keyHash: string
}

export const maxPages = 2000

// 合并前只校验页序、数据结构和限额。页码从 1 开始，允许整批都是空页。
export function pdfPageSequence(input: unknown, expected?: number): PdfPage[] {
  if (!Array.isArray(input) || !input.length || (expected !== undefined && input.length !== expected))
    throw new HttpError(400, 'PDF 解析结果缺页，请重新导入')
  if (input.length > maxPages) throw new HttpError(413, 'PDF 页数过多，请拆分文档')
  let length = 0
  const pages = input.map((item, index) => {
    if (
      item?.page !== index + 1 ||
      typeof item.text !== 'string' ||
      item.text.includes('\0') ||
      !item.text.isWellFormed()
    )
      throw new HttpError(400, 'PDF 页码或文字无效')
    length = countDocumentChars(item.text, length)
    return { page: index + 1, text: item.text as string }
  })
  return pages
}

// 完整文档还必须含正文。是否能产生有效片段，由分片时过滤页脚等内容后确定。
export function pdfPages(
  input: unknown,
  expected?: number,
  emptyMessage = 'PDF 没有可提取的文字，扫描件请选择云端识别，或先用 OCR 添加文字层'
): PdfPage[] {
  const pages = pdfPageSequence(input, expected)
  if (!pages.some(({ text }) => text.trim())) throw new HttpError(400, emptyMessage)
  return pages
}

export const textOptions = {
  useWasm: false,
  disableFontFace: true,
  useSystemFonts: false,
  stopAtErrors: true
}
