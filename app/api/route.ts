import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'

export async function GET() {
  try {
    await requireUserId()
    const data = 'hello world'
    return sendJson({ data })
  } catch (error) {
    return sendError(error)
  }
}
