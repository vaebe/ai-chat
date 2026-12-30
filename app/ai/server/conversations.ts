import 'server-only'
import { db } from '@/lib/prisma'
import { DEFAULT_CONVERSATION_NAME, type AiConversation, type AiMessage } from '@/app/ai/conversation'
import { type ModelMessage, type UIMessage, generateText } from 'ai'
import { sql, transaction } from '@/lib/db'
import { readScope, emptyScope, saveScope } from '@/app/ai/knowledge/server/scope'
import { HttpError } from '@/lib/http'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'
import type { TurnMeta } from '@/app/api/chat/turns'

export interface GetAiConversationListProps {
  page?: number
  pageSize?: number
  offset?: number
}

export async function listConversations(userId: string, props?: GetAiConversationListProps) {
  const { page = 1, pageSize = 10, offset = (page - 1) * pageSize } = props || {}

  const conversations = db.orm.public.AiConversation.where({ userId, deletedAt: null })
  const list = await conversations
    .orderBy([(item) => item.createdAt.desc(), (item) => item.id.desc()])
    .offset(offset)
    .limit(pageSize)
    .all()

  const { total } = await conversations.aggregate((agg) => ({ total: agg.count() }))

  return { list, total, currentPage: Math.floor(offset / pageSize) + 1, totalPages: Math.ceil(total / pageSize) }
}

function generateAiConversationTitlePrompt(list: Array<AiMessage>) {
  const msg = list.map((item) => {
    const parts = JSON.parse(item.parts) as UIMessage['parts']
    const content = parts
      .filter((s) => s.type === 'text')
      .map((item) => item.text)
      .join(',')

    return {
      content,
      role: item.role as ModelMessage['role']
    }
  })

  return `
    根据以下一段对话内容，提取其核心信息，并生成一个标题和描述：
    对话内容："${JSON.stringify(msg)}"。
    非常重要
      - 无需使用 markdown 格式返回。
    要求：
      - 标题不超过18个字。
      - 描述不超过50字。
      - 保持语言简洁明了。
      - 输出结果格式为：{"name":"","desc":""}。
  `
}

export async function generateTitle(
  userId: string,
  id: string
): Promise<{ name: string; desc: string } | null | undefined> {
  // 用户已经改名时，跳过标题生成。
  const untitled = { id, userId, deletedAt: null, name: DEFAULT_CONVERSATION_NAME }
  const list = await db.orm.public.AiMessage.where({ conversationId: id, userId, deletedAt: null })
    .where((item) => item.conversation.some(untitled))
    .orderBy((item) => item.createdAt.asc())
    .limit(2)
    .all()

  if (!list.length) return

  // 标题按首轮而非当前会话范围判断，切库后也不能将原回复交给标题模型。
  const complete =
    list[0].role === 'user' &&
    list[1]?.role === 'assistant' &&
    list.every((item) => {
      const meta: Partial<TurnMeta> = JSON.parse(item.metadata ?? '{}') ?? {}
      return (
        (meta.knowledgeMode ?? 'off') === 'off' &&
        (meta.turnId ?? list[0].id) === list[0].id &&
        (meta.turnStatus ?? 'completed') === 'completed' &&
        meta.answerStatus !== 'partial'
      )
    })
  const first = (JSON.parse(list[0].parts) as UIMessage['parts']).find((p) => p.type === 'text')
  const info = !complete
    ? {
        name: Array.from(first?.text.trim() || '知识库问答')
          .slice(0, 18)
          .join(''),
        desc: ''
      }
    : JSON.parse(
        (
          await generateText({
            model: 'google/gemini-2.5-flash-lite',
            prompt: generateAiConversationTitlePrompt(list)
          })
        ).text
      )

  // 模型返回前用户也可能改名，写入时再检查一次默认标题。
  const updated = await db.orm.public.AiConversation.where(untitled).updateAndCount({
    name: info.name,
    desc: info.desc
  })
  return updated ? info : null
}

export async function createConversation(
  userId: string,
  input: { name: string; uid: string } & Pick<KnowledgeScope, 'knowledgeMode' | 'baseIds'>
) {
  const { name, uid, knowledgeMode } = input
  if (knowledgeMode === 'off') {
    const info = await db.orm.public.AiConversation.create({ id: uid, name, userId })
    return { ...info, ...emptyScope() }
  }
  return transaction(async (q) => {
    const [conversation] = await q<AiConversation>(
      'INSERT INTO ai_conversation (id,name,"userId","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now()) RETURNING *',
      [uid, name, userId]
    )
    const scope = await saveScope(q, userId, uid, input, 0)
    return { ...conversation, ...scope }
  })
}

export async function removeConversation(userId: string, id: string) {
  return transaction(async (q) => {
    const rows = await q(
      'UPDATE ai_conversation SET "deletedAt"=now(),"updatedAt"=now() WHERE id=$1 AND "userId"=$2 AND "deletedAt" IS NULL RETURNING id',
      [id, userId]
    )
    if (!rows.length) throw new HttpError(404, '对话不存在或已删除')
    await q(
      'UPDATE ai_message SET "deletedAt"=now() WHERE "conversationId"=$1 AND "userId"=$2 AND "deletedAt" IS NULL',
      [id, userId]
    )
    await q('DELETE FROM conversation_summary WHERE "conversationId"=$1 AND "userId"=$2', [id, userId])
    await q('DELETE FROM conversation_scope WHERE "conversationId"=$1 AND "userId"=$2', [id, userId])
  })
}

export async function updateConversation(
  userId: string,
  { id, name, desc }: { id: string; name: string; desc?: string }
) {
  return db.orm.public.AiConversation.where({ id, userId, deletedAt: null }).updateFirst({
    name,
    ...(desc ? { desc } : {})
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
