import 'server-only'
import { ZodError } from 'zod'
import { requireUserId } from '@/lib/auth'
import { HttpError, type ApiResponse } from '@/lib/http'
import { logFailure } from '@/lib/log'

export function knowledgeError(error: unknown, fallback = '知识库暂不可用，请稍后重试', versionId?: string) {
  if (error instanceof HttpError) return error
  if (error instanceof ZodError) return new HttpError(400, '请检查提交的文档信息和大小')

  logFailure(versionId ? '识别任务读写' : fallback, error, { versionId })
  if (error instanceof Error && 'code' in error && (error.code === '42P01' || error.code === '42703'))
    return new HttpError(503, '知识库数据表尚未准备好，请先完成数据库迁移')
  return new HttpError(503, fallback)
}

// Server Actions 只返回可序列化的业务结果。
export async function authorized<T>(fn: (userId: string) => Promise<T>, fallback?: string): Promise<ApiResponse<T>> {
  try {
    const userId = await requireUserId()
    return { code: 0, msg: '成功', data: await fn(userId) }
  } catch (error) {
    const { status, message } = knowledgeError(error, fallback)
    return { code: status, msg: message }
  }
}
