import { generateText, Output } from 'ai'
import { z } from 'zod'
import { requireUserId } from '@/lib/auth'
import { HttpError, requireSameOrigin } from '@/lib/http'
import { db } from '@/lib/prisma'
import { sendError, sendJson } from '@/lib/response'
import { DEFAULT_CONVERSATION_NAME } from '@/app/ai/conversation'
import { firstTurnTitle } from '@/app/api/chat/conversations/rules'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const { id } = await params
    if (!id.trim() || id.length > 128) throw new HttpError(400, '对话参数错误')
    const untitled = { id, userId, deletedAt: null, name: DEFAULT_CONVERSATION_NAME }
    const messages = await db.orm.public.AiMessage.where({ conversationId: id, userId, deletedAt: null })
      .where((item) => item.conversation.some(untitled))
      .orderBy((item) => item.createdAt.asc())
      .select('id', 'role', 'metadata', 'parts')
      .limit(2)
      .all()
    const title = firstTurnTitle(messages)
    if (!title) return sendJson({ data: null })

    const info = title.prompt
      ? (
          await generateText({
            model: 'google/gemini-2.5-flash-lite',
            prompt: title.prompt,
            output: Output.object({ schema: z.object({ name: z.string().trim().min(1), desc: z.string() }) })
          })
        ).output
      : title
    // 模型返回前用户也可能改名，写入时再次检查默认标题。
    const updated = await db.orm.public.AiConversation.where(untitled).updateAndCount(info)
    return sendJson({ data: updated ? info : null })
  } catch (error) {
    return sendError(error)
  }
}
