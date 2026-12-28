'use server'

import { auth } from '@clerk/nextjs/server'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { HttpError, type ApiResponse } from '@/lib/http'
import type { RetrievalPreview } from '@/app/ai/knowledge/types'
import { checkPreview, searchKnowledge } from '@/app/ai/knowledge/search/query'

const schema = z.strictObject({
  baseIds: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(128)
        .regex(/^[\w-]+$/)
    )
    .min(1)
    .max(3)
    .refine((ids) => new Set(ids).size === ids.length),
  query: z
    .string()
    .trim()
    .min(1)
    .max(1800)
    .refine((value) => !value.includes('\0'))
})
const unavailable = { empty: '知识库暂无资料', indexing: '资料仍在处理中', failed: '资料处理失败，请先重试导入' }

export async function testRetrieval(input: z.input<typeof schema>): Promise<ApiResponse<RetrievalPreview>> {
  const { userId } = await auth()
  if (!userId) return { code: 401, msg: '请先登录' }
  const parsed = schema.safeParse(input)
  if (!parsed.success) return { code: 400, msg: '请检查知识库范围和问题长度' }
  try {
    const result = await searchKnowledge({ ...parsed.data, userId, requestId: randomUUID() })
    if (result.status !== 'ready') return { code: 409, msg: unavailable[result.status] }
    if (result.clarification) return { code: 409, msg: result.clarification }
    await checkPreview(
      userId,
      parsed.data.baseIds,
      result.preview.map((item) => item.chunkId)
    )
    const items = result.preview.map((item) => ({ ...item, reason: item.selected ? '预计选用' : item.reason }))
    return { code: 0, msg: result.notice ?? '检索完成', data: { ...result.report, items } }
  } catch (error) {
    return error instanceof HttpError
      ? { code: error.status, msg: error.message }
      : { code: 503, msg: '资料检索失败，请稍后重试' }
  }
}
