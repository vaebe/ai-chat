import { requireUserId } from '@/lib/auth'
import { HttpError, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { removeConversation } from '@/app/api/chat/conversations'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const { id } = await params
    if (!id.trim() || id.length > 128) throw new HttpError(400, '对话参数错误')
    await removeConversation(userId, id)
    return sendJson({ data: null })
  } catch (error) {
    return sendError(error)
  }
}
