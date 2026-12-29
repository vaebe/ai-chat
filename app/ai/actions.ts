'use server'

import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { sql, transaction } from '@/lib/db'
import { saveScope, scopeInput } from '@/app/ai/knowledge/server/scope'
import { HttpError, type ApiResponse, type PaginationResponse } from '@/lib/http'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'
import { cancelRecordedTurn, recordedTurnStatus } from '@/app/ai/server/turns'
import {
  createConversation,
  generateTitle,
  listConversations,
  readConversation,
  removeConversation,
  updateConversation,
  type GetAiConversationListProps
} from '@/app/ai/server/conversations'
import { restoreCitations } from '@/app/ai/knowledge/server/citations'
import { displayMessage } from '@/app/ai/server/chat-display'
import type { AiConversation, AiMessage } from '@/app/ai/conversation'

async function action<T>(
  run: (userId: string) => Promise<ApiResponse<T>>,
  fallback: string,
  code = -1
): Promise<ApiResponse<T>> {
  const { userId } = await auth()
  if (!userId) return { code: 401, msg: code === -1 ? '无权限!' : '请先登录' }
  try {
    return await run(userId)
  } catch (error) {
    if (error instanceof HttpError) return { code: error.status, msg: error.message }
    return { code, msg: fallback }
  }
}

export async function getAiConversationList(
  props?: GetAiConversationListProps
): Promise<PaginationResponse<AiConversation>> {
  return action(
    async (userId) => ({ code: 0, msg: '获取对话列表成功', data: await listConversations(userId, props) }),
    '获取对话列表失败'
  )
}

// 一并返回对话信息，页头无需依赖侧栏分页。只有页面回放才需要补齐全部来源标签。
export async function getAiMessages(
  id: string
): Promise<ApiResponse<AiConversation & KnowledgeScope & { messages: AiMessage[] }>> {
  return action(async (userId) => {
    if (!id) return { code: 400, msg: '参数不正确!' }
    const { conversation, scope } = await readConversation(userId, id)
    await restoreCitations(sql, userId, conversation.messages)
    return {
      code: 0,
      msg: '获取AI消息详情成功',
      data: { ...conversation, ...scope, messages: conversation.messages.map(displayMessage) }
    }
  }, '获取AI消息详情失败')
}

export async function generateAiConversationTitle(id: string): Promise<ApiResponse<{ name: string; desc: string }>> {
  return action(async (userId) => {
    if (!id) return { code: 400, msg: '参数不正确!' }
    const data = await generateTitle(userId, id)
    if (data === undefined) return { code: -1, msg: '没有可自动生成标题的对话' }
    if (!data) return { code: -1, msg: '对话已改名或删除，已跳过自动标题' }
    return { code: 0, msg: '生成对话名称成功', data }
  }, '生成对话名称失败')
}

const CreateAiConversationSchema = z
  .object({
    name: z.string().min(1, { message: '对话名称不能为空' }),
    uid: z.string().min(1, { message: 'uid不能为空' }).max(128)
  })
  .and(scopeInput)

export async function createAiConversation(
  props: z.input<typeof CreateAiConversationSchema>
): Promise<ApiResponse<AiConversation & KnowledgeScope>> {
  return action(async (userId) => {
    const parsed = CreateAiConversationSchema.safeParse(props)
    if (!parsed.success) return { code: 400, msg: parsed.error.issues[0].message }
    return { code: 0, msg: '创建对话成功', data: await createConversation(userId, parsed.data) }
  }, '创建对话失败')
}

export async function removeAiConversation(id: string): Promise<ApiResponse> {
  return action(async (userId) => {
    await removeConversation(userId, id)
    return { code: 0, msg: '删除对话成功' }
  }, '删除对话失败!')
}

const UpdateAiConversationSchema = z.object({
  name: z.string().min(1, { message: '对话名称不能为空' }),
  id: z.string().min(1, { message: 'id 不能为空' }),
  desc: z.string().optional()
})

export async function updateAiConversation(
  props: z.infer<typeof UpdateAiConversationSchema>
): Promise<ApiResponse<AiConversation>> {
  return action(async (userId) => {
    const data = await updateConversation(userId, UpdateAiConversationSchema.parse(props))
    if (!data) return { code: -1, msg: '对话不存在' }
    return { code: 0, msg: '更新对话成功', data }
  }, '更新对话失败!')
}

const update = z.object({ id: z.string().min(1), expectedRevision: z.number().int().nonnegative() }).and(scopeInput)
const key = z.string().trim().min(1).max(128)
const turnKey = z.object({ id: key, turnId: key })

export async function updateConversationKnowledge(
  input: z.output<typeof update>
): Promise<ApiResponse<KnowledgeScope>> {
  return action(
    async (userId) => {
      const result = update.safeParse(input)
      if (!result.success) return { code: 400, msg: '请选择至多三个知识库' }
      const data = await transaction((q) =>
        saveScope(q, userId, result.data.id, result.data, result.data.expectedRevision)
      )
      return { code: 0, msg: '范围已更新', data }
    },
    '保存失败，请重试',
    503
  )
}

export async function cancelTurn(input: z.output<typeof turnKey>): Promise<ApiResponse<{ status: string }>> {
  return action(
    async (userId) => {
      const result = turnKey.safeParse(input)
      if (!result.success) return { code: 400, msg: '轮次参数错误' }
      const status = await cancelRecordedTurn(userId, result.data.id, result.data.turnId)
      return { code: 0, msg: '已核对轮次状态', data: { status } }
    },
    '保存失败，请重试',
    503
  )
}

export async function getTurnStatus(input: z.output<typeof turnKey>): Promise<ApiResponse<{ status: string }>> {
  return action(
    async (userId) => {
      const result = turnKey.safeParse(input)
      if (!result.success) return { code: 400, msg: '轮次参数错误' }
      const status = await recordedTurnStatus({ userId, ...result.data })
      return { code: 0, msg: '已获取轮次状态', data: { status } }
    },
    '获取轮次状态失败，请重试',
    503
  )
}
