import { requireUserId } from '@/lib/auth'
import { requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { removeConversation } from '@/app/api/chat/conversations'
import { conversationId } from '@/app/api/chat/conversations/rules'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const id = conversationId((await params).id)
    await removeConversation(userId, id)
    return sendJson({ data: null })
  } catch (error) {
    return sendError(error)
  }
}
