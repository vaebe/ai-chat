import { requireUserId } from '@/lib/auth'
import { HttpError } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { turnKey } from '../../request'
import { recordedTurnStatus } from '../../turns'

export async function GET(request: Request) {
  try {
    const userId = await requireUserId()
    const key = turnKey.safeParse(Object.fromEntries(new URL(request.url).searchParams))
    if (!key.success) throw new HttpError(400, '轮次参数错误')
    const status = await recordedTurnStatus({ userId, ...key.data })
    return sendJson({ data: { status } })
  } catch (error) {
    return sendError(error)
  }
}
