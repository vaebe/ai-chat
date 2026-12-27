import { UIMessage } from 'ai'
import { ApiRes } from '@/lib/utils'
import { auth } from '@clerk/nextjs/server'
import { db } from '@/lib/prisma'
import type { AiConversation, AiMessage } from '@/types/ai'

interface CreateAiMessageProps {
  message: UIMessage
  chatId: string
}

// 创建 ai 消息
export async function createAiMessage(opts: CreateAiMessageProps): Promise<ApiRes> {
  const { userId } = await auth()
  if (!userId) {
    return { code: 401, msg: `无权限!` }
  }

  const { message, chatId } = opts

  if (!chatId || !message?.id) {
    return { code: 400, msg: `参数不正确!` }
  }

  const { id, role, metadata, parts } = message

  try {
    return await db.transaction(async (tx) => {
      // 保存期间锁住对话，避免校验通过后对话已被删除。
      const conversation = await tx.orm.public.AiConversation.where({ id: chatId, userId, deletedAt: null })
        .select('id')
        .forShare()
        .first()
      if (!conversation) return { code: 404, msg: '对话不存在或已删除' }

      const data = {
        role,
        ...(metadata === undefined ? {} : { metadata: JSON.stringify(metadata) }),
        parts: JSON.stringify(parts)
      }
      const owner = { userId, conversationId: chatId }
      await tx.orm.public.AiMessage.where({ ...owner, deletedAt: null }).upsert({
        create: { id, ...owner, ...data },
        update: data
      })

      return { code: 0, msg: '保存 AI 对话信息成功' }
    })
  } catch (error) {
    console.error(`保存 AI 对话信息失败:`, error)
    return { code: -1, msg: '保存 AI 对话信息失败' }
  }
}

// 一并返回对话信息，页头无需依赖侧栏分页。
export async function getAiMessages(id: string): Promise<ApiRes<AiConversation & { messages: AiMessage[] }>> {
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

    return { code: 0, msg: '获取AI消息详情成功', data: conversation }
  } catch {
    return { code: -1, msg: '获取AI消息详情失败' }
  }
}

export async function removeAiMessage(id: string): Promise<ApiRes<AiMessage>> {
  const { userId } = await auth()
  if (!userId) {
    return { code: 401, msg: `无权限!` }
  }

  if (!id) {
    return { code: 400, msg: `参数不正确!` }
  }

  try {
    const deleted = await db.orm.public.AiMessage.where({ id, userId, deletedAt: null })
      .where((item) => item.conversation.some({ userId, deletedAt: null }))
      .deleteFirst()
    if (!deleted) return { code: -1, msg: '消息不存在' }

    return { code: 0, msg: `删除AI消息成功`, data: deleted }
  } catch {
    return { code: -1, msg: '删除AI消息失败' }
  }
}
