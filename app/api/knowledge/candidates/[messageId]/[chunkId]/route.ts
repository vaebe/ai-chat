import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { readCandidate } from '@/app/ai/knowledge/server/citations'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'

export async function GET(_request: Request, { params }: { params: Promise<{ messageId: string; chunkId: string }> }) {
  try {
    const userId = await requireUserId()
    const { messageId, chunkId } = await params
    const data = await readCandidate(userId, messageId, chunkId)
    return sendJson({ data })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}
