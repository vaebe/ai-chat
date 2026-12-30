import { z } from 'zod'
import { requireUserId } from '@/lib/auth'
import { sql } from '@/lib/db'
import { HttpError, readJson, requireSameOrigin } from '@/lib/http'
import { db } from '@/lib/prisma'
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

const changes = z
  .strictObject({ name: z.string().trim().min(1).optional(), desc: z.string().optional() })
  .refine(({ name, desc }) => name !== undefined || desc !== undefined)

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const { id } = await params
    if (!id.trim() || id.length > 128) throw new HttpError(400, '对话参数错误')
    const input = changes.safeParse(await readJson(request))
    if (!input.success) throw new HttpError(400, '请提供有效的对话名称或描述')
    const updated = await db.orm.public.AiConversation.where({ id, userId, deletedAt: null }).updateAndCount(input.data)
    if (!updated) throw new HttpError(404, '对话不存在或已删除')
    return sendJson({ data: null })
  } catch (error) {
    return sendError(error)
  }
}
