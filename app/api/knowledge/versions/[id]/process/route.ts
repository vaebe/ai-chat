import { RateLimitError } from '@/app/ai/knowledge/server/usage'
import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { z } from 'zod'
import { readJson } from '@/lib/http'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { imports } from '@/app/ai/knowledge/import/server/imports'

const batch = z.object({ offset: z.number().int().nonnegative(), resume: z.boolean().optional() })

// 每次请求只处理当前一批。重复请求不会替浏览器启动下一批。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    const { id } = await params
    const { offset, resume } = batch.parse(await readJson(request))
    const data = await imports.processVersion(userId, id, offset, resume)
    return sendJson({ data })
  } catch (error) {
    const response = sendError(knowledgeError(error))
    if (error instanceof RateLimitError && error.retryAfterMs) {
      response.headers.set('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
    }
    return response
  }
}
