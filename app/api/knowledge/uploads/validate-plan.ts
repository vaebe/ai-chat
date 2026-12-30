import 'server-only'
import { z } from 'zod'
import { HttpError } from '@/lib/http'
import { decodeText, sourceText, maxInputBytes, type Chunk, type Section } from '@/app/ai/knowledge/import/split'
import { documentChunks, countDocumentChars, planBytes } from '@/app/ai/knowledge/import/limits'
import { pdfPages, type PdfPage, type PdfSelection } from '@/app/ai/knowledge/import/pdf'
import { pluginFor } from '@/app/ai/knowledge/import/formats'

export const planFile = z.strictObject({
  size: z.number().int().positive().max(planBytes),
  digest: z.string().regex(/^[a-f0-9]{64}$/)
})

const index = z.number().int().nonnegative()
const label = z
  .string()
  .max(4096)
  .refine((s) => !s.includes('\0') && s.isWellFormed())
const schema = z.strictObject({
  digest: z.string(),
  sections: z.unknown().optional(),
  spans: z
    .array(z.tuple([index, index, index.nullable(), index.nullable(), index, index, index]))
    .min(1)
    .max(documentChunks),
  labels: z.array(label).max(documentChunks * 3)
})
function invalid(): never {
  throw new HttpError(400, '文档分片与原文不符，请重新导入')
}

// 只校验 Worker 的切点，不在服务端重跑分片算法。原文、向量输入长度和页码均需核实。
export function validatePlan(name: string, digest: string, bytes: Uint8Array, input: unknown, cloud: boolean) {
  const data = schema.parse(input)
  if (data.digest !== digest) invalid()
  const format = cloud ? 'pages' : pluginFor(name).output
  let pages: PdfPage[] | undefined
  let sections: Section[]
  if (format === 'text') {
    if (data.sections !== undefined) invalid()
    sections = [{ text: decodeText(bytes) }]
  } else if (format === 'pages') {
    pages = pdfPages(data.sections)
    sections = pages
  } else {
    sections = z
      .array(z.object({ text: z.string(), paragraph: index }))
      .min(1)
      .parse(data.sections)
    let chars = 0,
      previous = 0
    for (const part of sections) {
      if (
        !part.paragraph ||
        part.paragraph <= previous ||
        !part.text.trim() ||
        !part.text.isWellFormed() ||
        part.text.includes('\0')
      )
        invalid()
      chars = countDocumentChars(part.text, chars)
      previous = part.paragraph
    }
  }
  const body = sourceText(sections)
  const chunks: Chunk[] = []
  let section = 0,
    base = 0,
    lastEnd = 0
  for (const [startOffset, endOffset, page, paragraph, title, context, header] of data.spans) {
    if (
      startOffset >= endOffset ||
      endOffset > body.length ||
      endOffset <= lastEnd ||
      startOffset < lastEnd - 160 ||
      endOffset - startOffset > 1200
    )
      invalid()
    while (section < sections.length && startOffset >= base + sections[section].text.length) {
      base += sections[section++].text.length + 1
    }
    const part = sections[section]
    if (!part || startOffset < base || (part.page ?? null) !== page || (part.paragraph ?? null) !== paragraph) invalid()
    if (pages && endOffset > base + part.text.length) invalid()
    const text = body.slice(startOffset, endOffset)
    const headingPath = data.labels[title],
      prefix = data.labels[context],
      tableHeader = data.labels[header]
    if (
      headingPath === undefined ||
      tableHeader === undefined ||
      !prefix ||
      !text.trim() ||
      !text.isWellFormed() ||
      Array.from(text).length > 600 ||
      Array.from(tableHeader).length > 606 ||
      Buffer.byteLength(prefix + text) > maxInputBytes
    )
      invalid()
    chunks.push({
      text,
      startOffset,
      endOffset,
      headingPath,
      page,
      paragraph,
      prefix,
      tableHeader: tableHeader || undefined
    })
    lastEnd = endOffset
  }
  return { pages, chunks }
}

// 识别结果保留子文档页序。部分选页时，逐页比对原文对应位置。
export function validateRecognition(pages: PdfPage[], selection: PdfSelection | null, stored?: string[]) {
  if (
    !stored ||
    pages.length !== (selection?.pageCount ?? stored.length) ||
    stored.length !== (selection?.pages.length ?? pages.length) ||
    stored.some((text, i) => pages[selection ? selection.pages[i] - 1 : i]?.text !== text)
  )
    throw new HttpError(400, '云端解析结果与分片不匹配')
}
