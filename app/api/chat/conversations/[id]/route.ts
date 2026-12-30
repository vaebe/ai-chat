import { requireUserId } from '@/lib/auth'
import { sql } from '@/lib/db'
import { HttpError } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { readConversation } from '@/app/api/chat/conversations'
import { toClientMessage } from '@/app/api/chat/client-messages'
import { restoreCitations } from '@/app/ai/knowledge/server/citations'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    const { id } = await params
    if (!id.trim() || id.length > 128) throw new HttpError(400, '对话参数错误')
    const { conversation, scope } = await readConversation(userId, id)
    const messages = conversation.messages.map(toClientMessage)
    await restoreCitations(sql, userId, messages)
    return sendJson({ data: { ...conversation, ...scope, messages } })
  } catch (error) {
    return sendError(error)
  }
}
