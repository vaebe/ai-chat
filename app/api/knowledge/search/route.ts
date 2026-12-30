import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { id } from '@/app/ai/knowledge/server/versions'
import { requireUserId } from '@/lib/auth'
import { HttpError, readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { checkPreview, searchKnowledge } from './query'
import { searchQuery } from './retrieval'

const input = z.strictObject({ baseId: id, query: searchQuery })
const unavailable = { empty: '知识库暂无资料', indexing: '资料仍在处理中', failed: '资料处理失败，请先重试导入' }

export async function POST(request: Request) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const parsed = input.safeParse(await readJson(request))
    if (!parsed.success) throw new HttpError(400, '请选择一个知识库并输入 1 至 1800 字的查询词')

    const { baseId, query } = parsed.data
    const result = await searchKnowledge({ userId, baseId, query, requestId: randomUUID() })
    const reason = result.status === 'ready' ? result.clarification : unavailable[result.status]
    if (reason) return sendError(new HttpError(409, reason), { report: result.report })

    await checkPreview(userId, baseId, result.preview)
    const items = result.preview.map((item) => ({ ...item, reason: item.selected ? '预计选用' : item.reason }))
    const report = { ...result.report, items, allChunksSelected: result.allChunksSelected }
    return sendJson({ data: { report, notice: result.notice } })
  } catch (error) {
    return sendError(knowledgeError(error, '资料检索失败，请稍后重试'))
  }
}
