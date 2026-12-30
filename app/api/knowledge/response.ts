import 'server-only'
import { ZodError } from 'zod'
import { HttpError } from '@/lib/http'
import { logFailure } from '@/lib/log'

export function knowledgeError(error: unknown, fallback = '知识库暂不可用，请稍后重试', versionId?: string) {
  if (error instanceof HttpError) return error
  if (error instanceof ZodError) return new HttpError(400, '请检查提交的文档信息和大小')

  logFailure(versionId ? '识别任务读写' : fallback, error, { versionId })
  if (error instanceof Error && 'code' in error && (error.code === '42P01' || error.code === '42703'))
    return new HttpError(503, '知识库数据表尚未准备好，请先完成数据库迁移')
  return new HttpError(503, fallback)
}
