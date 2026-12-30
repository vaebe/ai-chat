import { removePersonalKey } from '@/app/api/config/llamaparse'
import { requireUserId } from '@/lib/auth'
import { requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'

export async function POST(request: Request) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    return sendJson({ data: await removePersonalKey(userId) })
  } catch (error) {
    return sendError(error)
  }
}
