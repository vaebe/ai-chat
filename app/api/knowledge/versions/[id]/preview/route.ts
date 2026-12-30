import { hash } from 'node:crypto'
import { z } from 'zod'
import { requireUserId } from '@/lib/auth'
import { HttpError, missing } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { pluginFor } from '@/app/ai/knowledge/import/formats'
import { previewPageSize } from '@/app/ai/knowledge/import/limits'
import { maxPages } from '@/app/ai/knowledge/import/pdf'
import { decodeText, sourceText } from '@/app/ai/knowledge/import/split'
import type { DocumentPreview } from '@/app/ai/knowledge/types'
import { withImportTransaction } from '@/app/ai/knowledge/server/documents'
import { id } from '@/app/ai/knowledge/server/versions'
import { knowledgeError } from '@/app/api/knowledge/response'
import { documentStorage } from '@/app/api/knowledge/storage'

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    const versionId = id.parse((await params).id)
    const page = z
      .number()
      .int()
      .min(1)
      .max(maxPages)
      .parse(Number(new URL(request.url).searchParams.get('page') ?? 1))
    return sendJson({ data: await previewDocument(userId, versionId, page) })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}

async function previewDocument(userId: string, versionId: string, page: number): Promise<DocumentPreview> {
  const initial = await withImportTransaction(userId, async (tx) => {
    const v = await tx.version(versionId)
    if (!v.uploaded || v.status !== 'ready') return missing()
    if (v.preparation === 'worker-cloud' || pluginFor(v.name).output === 'pages')
      return { cached: true as const, name: v.name, ...(await tx.pdf.text(v.id, page)) }
    return { cached: false as const, v }
  })
  if (initial.cached) return { name: initial.name, text: initial.text, pages: initial.pages }
  const { v } = initial
  const bytes = await documentStorage.get(v.objectKey, v.size)
  if (bytes.length !== v.size || hash('sha256', bytes) !== v.digest) throw new HttpError(409, '文档原件校验失败')
  const plugin = pluginFor(v.name)
  const content =
    plugin.output === 'text'
      ? decodeText(bytes)
      : await plugin.read(new File([new Uint8Array(bytes)], v.name), 'browser')
  if (typeof content !== 'string' && !Array.isArray(content)) throw new HttpError(409, '原文不可用，请重新导入')
  const text = typeof content === 'string' ? content : sourceText(content)
  const current = await withImportTransaction(userId, (tx) => tx.version(v.id))
  if (current.status !== 'ready') return missing()
  const pages = Math.max(1, Math.ceil(text.length / previewPageSize))
  if (page > pages) throw new HttpError(400, '预览页码超出范围')
  if (pages === 1) return { name: v.name, text }

  // 按 UTF-16 偏移分页，边界避开代理对，拼回去仍是原文。
  const boundary = (index: number) => {
    const pos = index * previewPageSize
    return /[\uDC00-\uDFFF]/.test(text.charAt(pos)) ? pos - 1 : pos
  }
  const startOffset = boundary(page - 1)
  return { name: v.name, text: text.slice(startOffset, boundary(page)), pages, startOffset }
}
