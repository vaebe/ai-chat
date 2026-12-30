import { requireUserId } from '@/lib/auth'
import { HttpError, readJson, requireSameOrigin } from '@/lib/http'
import { db } from '@/lib/prisma'
import { sendError, sendJson } from '@/lib/response'
import { scopeInput } from '@/app/api/_shared/conversation-knowledge'
import { createConversation } from '@/app/api/chat/conversations'
import { conversationPage, conversationPageSize } from './rules'

export async function GET(request: Request) {
  try {
    const userId = await requireUserId()
    const offset = Number(new URL(request.url).searchParams.get('offset'))
    if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, '起始位置必须是非负整数')
    const rows = await db.orm.public.AiConversation.where({ userId, deletedAt: null })
      .orderBy([(item) => item.createdAt.desc(), (item) => item.id.desc()])
      .select('id', 'name')
      .offset(offset)
      .limit(conversationPageSize + 1)
      .all()
    return sendJson({ data: conversationPage(rows) })
  } catch (error) {
    return sendError(error)
  }
}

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
