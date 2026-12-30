import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { readJson, requireSameOrigin } from '@/lib/http'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { authorizeUpload } from './authorize'

export async function POST(request: Request) {
  try {
    requireSameOrigin(request)
    const userId = await requireUserId()
    const input = await readJson(request)
    const data = await authorizeUpload(userId, input)
    return sendJson({ data })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}
