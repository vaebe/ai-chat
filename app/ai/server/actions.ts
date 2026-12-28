'use server'

import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { transaction } from '@/lib/db'
import { saveScope, scopeInput } from '@/app/ai/knowledge/server/scope'
import { HttpError, type ApiResponse } from '@/lib/http'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'
import { cancelRecordedTurn, recordedTurnStatus } from '@/app/ai/server/turns'

const update = z.object({ id: z.string().min(1), expectedRevision: z.number().int().nonnegative() }).and(scopeInput)
const key = z.string().trim().min(1).max(128)
const turnKey = z.object({ id: key, turnId: key })
function failure(error: unknown) {
  if (error instanceof HttpError) return { code: error.status, msg: error.message }
  return { code: 503, msg: '保存失败，请重试' }
}

export async function updateConversationKnowledge(
  input: z.output<typeof update>
): Promise<ApiResponse<KnowledgeScope>> {
  const { userId } = await auth()
  if (!userId) return { code: 401, msg: '请先登录' }
  const result = update.safeParse(input)
  if (!result.success) return { code: 400, msg: '请选择至多三个知识库' }
  try {
    const data = await transaction((q) =>
      saveScope(q, userId, result.data.id, result.data, result.data.expectedRevision)
    )
    return { code: 0, msg: '范围已更新', data }
  } catch (error) {
    return failure(error)
  }
}

export async function cancelTurn(input: z.output<typeof turnKey>): Promise<ApiResponse<{ status: string }>> {
  const { userId } = await auth()
  if (!userId) return { code: 401, msg: '请先登录' }
  const result = turnKey.safeParse(input)
  if (!result.success) return { code: 400, msg: '轮次参数错误' }
  try {
    const status = await cancelRecordedTurn(userId, result.data.id, result.data.turnId)
    return { code: 0, msg: '已核对轮次状态', data: { status } }
  } catch (error) {
    return failure(error)
  }
}

export async function getTurnStatus(input: z.output<typeof turnKey>): Promise<ApiResponse<{ status: string }>> {
  const { userId } = await auth()
  if (!userId) return { code: 401, msg: '请先登录' }
  const result = turnKey.safeParse(input)
  if (!result.success) return { code: 400, msg: '轮次参数错误' }
  try {
    const status = await recordedTurnStatus({ userId, ...result.data })
    return { code: 0, msg: '已获取轮次状态', data: { status } }
  } catch (error) {
    if (error instanceof HttpError) return failure(error)
    return { code: 503, msg: '获取轮次状态失败，请重试' }
  }
}
