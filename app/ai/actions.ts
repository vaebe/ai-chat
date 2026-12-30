'use server'

import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { HttpError, type ApiResponse, type PaginationResponse } from '@/lib/http'
import {
  generateTitle,
  listConversations,
  removeConversation,
  updateConversation,
  type GetAiConversationListProps
} from '@/app/ai/server/conversations'
import type { AiConversation } from '@/app/ai/conversation'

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

export async function generateAiConversationTitle(id: string): Promise<ApiResponse<{ name: string; desc: string }>> {
  return action(async (userId) => {
    if (!id) return { code: 400, msg: '参数不正确!' }
    const data = await generateTitle(userId, id)
    if (data === undefined) return { code: -1, msg: '没有可自动生成标题的对话' }
    if (!data) return { code: -1, msg: '对话已改名或删除，已跳过自动标题' }
    return { code: 0, msg: '生成对话名称成功', data }
  }, '生成对话名称失败')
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
