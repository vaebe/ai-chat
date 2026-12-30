import 'server-only'
import { nanoid } from 'nanoid'
import { db } from '@/lib/prisma'
import { DEFAULT_CONVERSATION_NAME, type AiConversation } from '@/app/ai/conversation'
import { sql, transaction } from '@/lib/db'
import { readScope, saveScope } from '@/app/api/_shared/conversation-knowledge'
import { HttpError } from '@/lib/http'
import { emptyScope } from '@/app/ai/knowledge/types'

export async function createConversation(userId: string, baseId: string | null) {
  const id = nanoid()
  const name = DEFAULT_CONVERSATION_NAME
  if (!baseId) {
    const info = await db.orm.public.AiConversation.create({ id, name, userId })
    return { ...info, ...emptyScope() }
  }
  return transaction(async (q) => {
    const [conversation] = await q<AiConversation>(
      'INSERT INTO ai_conversation (id,name,"userId","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now()) RETURNING *',
      [id, name, userId]
    )
    const scope = await saveScope(q, userId, id, baseId, 0)
    return { ...conversation, ...scope }
  })
}

export async function readConversation(userId: string, id: string) {
  const conversation = await db.orm.public.AiConversation.where({ id, userId, deletedAt: null })
    .include('messages', (messages) =>
      messages.where({ userId, deletedAt: null }).orderBy((item) => item.createdAt.asc())
    )
    .first()
  if (!conversation) throw new HttpError(404, '对话不存在或已删除')

  const scope = await readScope(sql, userId, id)
  return { conversation, scope }
}
