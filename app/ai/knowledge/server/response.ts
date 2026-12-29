import 'server-only'
import { auth } from '@clerk/nextjs/server'
import { ZodError } from 'zod'
import { HttpError, type ApiResponse } from '@/lib/http'

export async function authorized<T>(
  fn: (userId: string) => Promise<T>,
  fallback = '知识库暂不可用，请稍后重试'
): Promise<ApiResponse<T> & { retryAfterMs?: number }> {
  try {
    const { userId } = await auth()
    if (!userId) throw new HttpError(401, '请先登录')
    return { code: 0, msg: '成功', data: await fn(userId) }
  } catch (error) {
    if (error instanceof HttpError) {
      if (
        error.status === 429 &&
        'retryAfterMs' in error &&
        typeof error.retryAfterMs === 'number' &&
        Number.isFinite(error.retryAfterMs) &&
        error.retryAfterMs > 0
      )
        return { code: 429, msg: error.message, retryAfterMs: error.retryAfterMs }
      return { code: error.status, msg: error.message }
    }
    if (error instanceof ZodError || error instanceof SyntaxError)
      return { code: 400, msg: '请检查提交的文档信息和大小' }
    if (error instanceof Error && 'code' in error && (error.code === '42P01' || error.code === '42703'))
      return { code: 503, msg: '知识库数据表尚未准备好，请先完成数据库迁移' }
    return { code: 503, msg: fallback }
  }
}

export async function respond<T>(fn: (userId: string) => Promise<T>) {
  const body = await authorized(fn)
  const headers = new Headers({ 'Cache-Control': 'private, no-store' })
  if (body.retryAfterMs) headers.set('Retry-After', String(Math.ceil(body.retryAfterMs / 1000)))
  return Response.json(body, { status: body.code || 200, headers })
}
