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

// Worker 分片失败时只向服务端提交错误类型，错误文字由双方共用。
const planErrors = {
  empty: '没有可建立索引的正文',
  characters: '文档正文超过 200 万字，请拆分文档',
  chunks: `片段过多，请拆成多份文档（每份最多 ${documentChunks} 段）`,
  size: '文档结构过大，请拆分后导入'
}
export class PlanError extends HttpError {
  readonly reason: keyof typeof planErrors
  constructor(reason: keyof typeof planErrors) {
    super(reason === 'empty' ? 400 : 413, planErrors[reason])
    this.reason = reason
  }
}

// 四种文档都按 Unicode 码点统计正文，避免把一个扩展汉字算作两个字。
export function countDocumentChars(text: string, count = 0) {
  for (let i = 0; i < text.length; i++) {
    if (++count > documentChars) throw new PlanError('characters')
    if (text.codePointAt(i)! > 0xffff) i++
  }
  return count
}
