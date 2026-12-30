import { requireUserId } from '@/lib/auth'
import { HttpError, readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { scopeInput } from '@/app/api/_shared/conversation-knowledge'
import { createConversation } from '@/app/api/chat/conversations'

export async function POST(request: Request) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const input = scopeInput.safeParse(await readJson(request))
    if (!input.success) throw new HttpError(400, '请选择一个知识库或清空选择')
    const data = await createConversation(userId, input.data.baseId)
    return sendJson({ data })
  } catch (error) {
    return sendError(error)
  }
}
