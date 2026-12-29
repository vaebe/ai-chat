import 'server-only'
import { auth } from '@clerk/nextjs/server'
import { ZodError } from 'zod'
import { HttpError, type ApiResponse } from '@/lib/http'

// 只提取错误类型、错误码和调用位置。原始 message 可能包含签名 URL 或文档内容。
export function logFailure(stage: string, error: unknown, details: Record<string, unknown> = {}) {
  const causes = []
  for (let cause = error; cause instanceof Error && causes.length < 4; cause = cause.cause) {
    const code = 'code' in cause ? cause.code : undefined
    causes.push({
      type: cause.name,
      code: typeof code === 'string' && /^[\w.-]{1,64}$/.test(code) ? code : undefined,
      frames: cause.stack?.match(/^ +at [^?\n]+/gm)?.slice(0, 3)
    })
  }
  console.error('知识库请求失败', JSON.stringify({ stage, ...details, causes }))
}

export async function authorized<T>(
  fn: (userId: string) => Promise<T>,
  fallback = '知识库暂不可用，请稍后重试',
  versionId?: string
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
    logFailure(versionId ? '识别任务读写' : '知识库接口', error, { versionId })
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
