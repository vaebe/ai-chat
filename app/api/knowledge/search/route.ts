import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { knowledgeError } from '@/app/api/knowledge/response'
import { id } from '@/app/api/knowledge/versions'
import { requireUserId } from '@/lib/auth'
import { HttpError, readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { QueryEmbeddingRateLimitError } from './embedding'
import { embeddingModel } from './profile'
import { checkPreview, searchKnowledge } from './query'
import { pausedNotice, searchQuery } from './retrieval'

const input = z.strictObject({ baseId: id, query: searchQuery })
const unavailable = {
  empty: '知识库暂无资料',
  indexing: '资料仍在处理中',
  paused: pausedNotice,
  failed: '资料处理失败，请先重试导入'
}

export async function POST(request: Request) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const parsed = input.safeParse(await readJson(request))
    if (!parsed.success) throw new HttpError(400, '请选择一个知识库并输入 1 至 1800 字的查询词')

    const { baseId, query } = parsed.data
    const requestId = randomUUID()
    const result = await searchKnowledge({
      userId,
      baseId,
      query,
      requestId,
      retry: {
        maxRetries: 5,
        maxTotalWaitMs: 90_000,
        signal: request.signal,
        diagnostics: { entry: 'manual_search', source: 'gateway', model: embeddingModel, requestId }
      }
    })
    const reason = result.status === 'ready' ? result.clarification : unavailable[result.status]
    if (reason) return sendError(new HttpError(409, reason), { report: result.report })

    await checkPreview(userId, baseId, result.preview)
    const items = result.preview.map((item) => ({ ...item, reason: item.selected ? '预计选用' : item.reason }))
    const report = { ...result.report, items, allChunksSelected: result.allChunksSelected }
    return sendJson({ data: { report, reason: result.reason, notice: result.notice } })
  } catch (error) {
    if (request.signal.aborted) return sendError(new HttpError(499, '检索已取消'))
    const response = sendError(knowledgeError(error, '资料检索失败，请稍后重试'))
    if (error instanceof QueryEmbeddingRateLimitError && error.retryAfterMs)
      response.headers.set('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
    return response
  }
}
