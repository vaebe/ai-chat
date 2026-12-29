import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { readCitation } from '@/app/ai/knowledge/server/citations'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'

export async function GET(_request: Request, { params }: { params: Promise<{ messageId: string; ref: string }> }) {
  try {
    const userId = await requireUserId()
    const { messageId, ref } = await params
    const data = await readCitation(userId, messageId, ref)
    return sendJson({ data })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}
