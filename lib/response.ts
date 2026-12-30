import 'server-only'
import { HttpError } from '@/lib/http'
import { logFailure } from '@/lib/log'

const headers = { 'Cache-Control': 'private, no-store' }

export function sendJson({ data }: { data: unknown }) {
  return Response.json({ code: 0, msg: '成功', data: data ?? null }, { headers })
}

export function sendError(error: unknown, data?: unknown) {
  if (error instanceof HttpError) {
    return Response.json({ code: error.status, msg: error.message, data }, { status: error.status, headers })
  }

  logFailure('接口处理', error)
  return Response.json({ code: 503, msg: '服务暂不可用，请稍后重试' }, { status: 503, headers })
}
