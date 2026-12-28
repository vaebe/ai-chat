import { HttpError } from '@/lib/http'

export const pdfBytes = 200 * 1024 * 1024
export const documentChunks = 12_000
export const browserResultBytes = 1_500_000
export const documentChars = 2_000_000
// 一个 Unicode 码点最多占 4 个 UTF-8 字节，另允许文件开头的 BOM。
export const textBytes = documentChars * 4 + 3
export const fileBytes = 10 * 1024 * 1024

export const planBytes = 32 * 1024 * 1024
export const previewPageSize = 50_000

// 四种文档都按 Unicode 码点统计正文，避免把一个扩展汉字算作两个字。
export function countDocumentChars(text: string, count = 0) {
  for (let i = 0; i < text.length; i++) {
    if (++count > documentChars) throw new HttpError(413, '文档正文超过 200 万字，请拆分文档')
    if (text.codePointAt(i)! > 0xffff) i++
  }
  return count
}
