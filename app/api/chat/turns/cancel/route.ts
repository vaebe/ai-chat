import { requireUserId } from '@/lib/auth'
import { HttpError, readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { turnKey } from '../../request'
import { cancelRecordedTurn } from '../../turns'

export async function POST(request: Request) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const key = turnKey.safeParse(await readJson(request))
    if (!key.success) throw new HttpError(400, '轮次参数错误')
    const status = await cancelRecordedTurn({ userId, ...key.data })
    return sendJson({ data: { status } })
  } catch (error) {
    return sendError(error)
  }
}
