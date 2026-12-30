import { randomUUID } from 'node:crypto'
import { generateText, Output } from 'ai'
import { z } from 'zod'
import { requireUserId } from '@/lib/auth'
import { HttpError, requireSameOrigin } from '@/lib/http'
import { db } from '@/lib/prisma'
import { isRateLimited, withRateLimitRetry } from '@/lib/rate-limit'
import { sendError, sendJson } from '@/lib/response'
import { DEFAULT_CONVERSATION_NAME } from '@/app/ai/conversation'
import { conversationId, firstTurnTitle, titleRetry } from '@/app/api/chat/conversations/rules'

async function generateTitle(prompt: string, signal: AbortSignal) {
  const model = 'google/gemini-2.5-flash-lite'
  const output = Output.object({ schema: z.object({ name: z.string().trim().min(1), desc: z.string() }) })
  try {
    const result = await withRateLimitRetry(
      () => generateText({ model, prompt, output, abortSignal: signal, maxRetries: 0 }),
      {
        ...titleRetry,
        signal,
        diagnostics: { entry: 'auto_title', source: 'gateway', model, requestId: randomUUID() }
      }
    )
    return result.output
  } catch (error) {
    if (signal.aborted) throw new HttpError(499, '标题生成已取消')
    if (isRateLimited(error)) throw new HttpError(429, '自动标题生成受限，可手动改名')
    throw error
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const id = conversationId((await params).id)
    const untitled = { id, userId, deletedAt: null, name: DEFAULT_CONVERSATION_NAME }
    const messages = await db.orm.public.AiMessage.where({ conversationId: id, userId, deletedAt: null })
      .where((item) => item.conversation.some(untitled))
      .orderBy((item) => item.createdAt.asc())
      .select('id', 'role', 'metadata', 'parts')
      .limit(2)
      .all()
    const title = firstTurnTitle(messages)
    if (!title) return sendJson({ data: null })

    const info = title.prompt ? await generateTitle(title.prompt, request.signal) : title
    // 模型返回前用户也可能改名，写入时再次检查默认标题。
    const updated = await db.orm.public.AiConversation.where(untitled).updateAndCount(info)
    return sendJson({ data: updated ? info : null })
  } catch (error) {
    return sendError(error)
  }
}
