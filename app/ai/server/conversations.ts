'use server'

import { auth } from '@clerk/nextjs/server'
import { db } from '@/lib/prisma'
import { DEFAULT_CONVERSATION_NAME, type AiConversation, type AiMessage } from '@/app/ai/conversation'
import { type ModelMessage, type UIMessage, generateText } from 'ai'
import { restoreCitations } from '@/app/ai/knowledge/server/citations'
import { z } from 'zod'
import { sql, transaction } from '@/lib/db'
import { readScope, emptyScope, saveScope, scopeInput } from '@/app/ai/knowledge/server/scope'
import { HttpError, type ApiResponse, type PaginationResponse } from '@/lib/http'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'

interface GetAiConversationListProps {
  page?: number
  pageSize?: number
  offset?: number
}

// 获取用户的对话分组
export async function getAiConversationList(
  props?: GetAiConversationListProps
): Promise<PaginationResponse<AiConversation>> {
  const { userId } = await auth()
  if (!userId) {
    return { code: 401, msg: `无权限!` }
  }

  try {
    const { page = 1, pageSize = 10, offset = (page - 1) * pageSize } = props || {}

    const conversations = db.orm.public.AiConversation.where({ userId, deletedAt: null })
    const list = await conversations
      .orderBy([(item) => item.createdAt.desc(), (item) => item.id.desc()])
      .offset(offset)
      .limit(pageSize)
      .all()

    const { total } = await conversations.aggregate((agg) => ({ total: agg.count() }))

    return {
      code: 0,
      msg: '获取对话列表成功',
      data: {
        list,
        total,
        currentPage: Math.floor(offset / pageSize) + 1,
        totalPages: Math.ceil(total / pageSize)
      }
    }
  } catch {
    return { code: -1, msg: '获取对话列表失败' }
  }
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

// 生成 AI 对话标题
export async function generateAiConversationTitle(id: string): Promise<ApiResponse<{ name: string; desc: string }>> {
  const { userId } = await auth()
  if (!userId) {
    return { code: 401, msg: `无权限!` }
  }

  if (!id) {
    return { code: 400, msg: '参数不正确!' }
  }

  try {
    // 用户已经改名时，跳过标题生成。
    const untitled = { id, userId, deletedAt: null, name: DEFAULT_CONVERSATION_NAME }
    const list = await db.orm.public.AiMessage.where({ conversationId: id, userId, deletedAt: null })
      .where((item) => item.conversation.some(untitled))
      .orderBy((item) => item.createdAt.asc())
      .limit(2)
      .all()

    if (!list.length) return { code: -1, msg: '没有可自动生成标题的对话' }

    // 标题按首轮而非当前会话范围判断，切库后也不能将原回复交给标题模型。
    const sensitive = list.some((item) => {
      const meta = JSON.parse(item.metadata ?? '{}') ?? {}
      return (
        (meta.knowledgeMode && meta.knowledgeMode !== 'off') || (meta.turnStatus && meta.turnStatus !== 'completed')
      )
    })
    const first = (JSON.parse(list[0].parts) as UIMessage['parts']).find((p) => p.type === 'text')
    const info = sensitive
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
    if (!updated) return { code: -1, msg: '对话已改名或删除，已跳过自动标题' }

    return { code: 0, msg: '生成对话名称成功', data: info }
  } catch {
    return { code: -1, msg: '生成对话名称失败' }
  }
}

const CreateAiConversationSchema = z
  .object({
    name: z.string().min(1, { message: '对话名称不能为空' }),
    uid: z.string().min(1, { message: 'uid不能为空' }).max(128)
  })
  .and(scopeInput)

// 创建 Ai 对话
export async function createAiConversation(
  props: z.input<typeof CreateAiConversationSchema>
): Promise<ApiResponse<AiConversation & KnowledgeScope>> {
  const { userId } = await auth()
  if (!userId) {
    return { code: 401, msg: `无权限!` }
  }

  // 对请求体进行验证
  const parsed = CreateAiConversationSchema.safeParse(props)

  if (!parsed.success) {
    // 当解析失败时，返回第一个错误信息
    const errorMessage = parsed.error.issues[0].message
    return { code: 400, msg: errorMessage }
  }

  try {
    // 解构验证后的数据
    const { name, uid, knowledgeMode } = parsed.data
    if (knowledgeMode !== 'off') {
      const data = await transaction(async (q) => {
        const [conversation] = await q<AiConversation>(
          'INSERT INTO ai_conversation (id,name,"userId","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now()) RETURNING *',
          [uid, name, userId]
        )
        const scope = await saveScope(q, userId, uid, parsed.data, 0)
        return { ...conversation, ...scope }
      })
      return { code: 0, msg: '创建对话成功', data }
    }

    const info = await db.orm.public.AiConversation.create({ id: uid, name, userId })
    return { code: 0, msg: '创建对话成功', data: { ...info, ...emptyScope() } }
  } catch (error) {
    if (error instanceof HttpError) return { code: error.status, msg: error.message }
    return { code: -1, msg: '创建对话失败' }
  }
}

// 删除 Ai 对话
export async function removeAiConversation(id: string): Promise<ApiResponse> {
  const { userId } = await auth()
  if (!userId) {
    return { code: 401, msg: `无权限!` }
  }

  try {
    return await transaction(async (q) => {
      const rows = await q(
        'UPDATE ai_conversation SET "deletedAt"=now(),"updatedAt"=now() WHERE id=$1 AND "userId"=$2 AND "deletedAt" IS NULL RETURNING id',
        [id, userId]
      )
      if (!rows.length) return { code: 404, msg: '对话不存在或已删除' }
      await q(
        'UPDATE ai_message SET "deletedAt"=now() WHERE "conversationId"=$1 AND "userId"=$2 AND "deletedAt" IS NULL',
        [id, userId]
      )
      await q('DELETE FROM conversation_summary WHERE "conversationId"=$1 AND "userId"=$2', [id, userId])
      await q('DELETE FROM conversation_scope WHERE "conversationId"=$1 AND "userId"=$2', [id, userId])
      return { code: 0, msg: '删除对话成功' }
    })
  } catch {
    return { code: -1, msg: '删除对话失败!' }
  }
}

const UpdateAiConversationSchema = z.object({
  name: z.string().min(1, { message: '对话名称不能为空' }),
  id: z.string().min(1, { message: 'id 不能为空' }),
  desc: z.string().optional()
})

// 更新 Ai 对话
export async function updateAiConversation(
  props: z.infer<typeof UpdateAiConversationSchema>
): Promise<ApiResponse<AiConversation>> {
  const { userId } = await auth()
  if (!userId) {
    return { code: 401, msg: `无权限!` }
  }

  try {
    const { id, name, desc } = UpdateAiConversationSchema.parse(props)

    const data = await db.orm.public.AiConversation.where({ id, userId, deletedAt: null }).updateFirst({
      name,
      ...(desc ? { desc } : {})
    })
    if (!data) return { code: -1, msg: '对话不存在' }

    return { code: 0, msg: '更新对话成功', data }
  } catch {
    return { code: -1, msg: '更新对话失败!' }
  }
}

// 一并返回对话信息，页头无需依赖侧栏分页。
export async function getAiMessages(
  id: string
): Promise<ApiResponse<AiConversation & KnowledgeScope & { messages: AiMessage[] }>> {
  const { userId } = await auth()
  if (!userId) {
    return { code: 401, msg: `无权限!` }
  }

  if (!id) {
    return { code: 400, msg: `参数不正确!` }
  }

  try {
    const conversation = await db.orm.public.AiConversation.where({ id, userId, deletedAt: null })
      .include('messages', (messages) =>
        messages.where({ userId, deletedAt: null }).orderBy((item) => item.createdAt.asc())
      )
      .first()
    if (!conversation) return { code: 404, msg: '对话不存在或已删除' }

    const scope = await readScope(sql, userId, id)
    await restoreCitations(sql, userId, conversation.messages)
    return { code: 0, msg: '获取AI消息详情成功', data: { ...conversation, ...scope } }
  } catch {
    return { code: -1, msg: '获取AI消息详情失败' }
  }
}
