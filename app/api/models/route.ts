import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { listChatModels } from '@/app/ai/server/model-catalog'

export async function GET() {
  try {
    await requireUserId()
    const data = await listChatModels()
    return sendJson({ data })
  } catch (error) {
    return sendError(error)
  }
}
