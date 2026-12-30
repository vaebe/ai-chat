import { getLlamaSettings, sourceInput, switchSource } from '@/app/api/config/llamaparse'
import { requireUserId } from '@/lib/auth'
import { HttpError, readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'

export async function GET() {
  try {
    const userId = await requireUserId()
    return sendJson({ data: await getLlamaSettings(userId) })
  } catch (error) {
    return sendError(error)
  }
}

export async function POST(request: Request) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const input = sourceInput.safeParse(await readJson(request))
    if (!input.success) throw new HttpError(400, '请选择解析来源')
    return sendJson({ data: await switchSource(userId, input.data.source) })
  } catch (error) {
    return sendError(error)
  }
}
