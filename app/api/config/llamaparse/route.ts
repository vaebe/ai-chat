import { keyInput, savePersonalKey } from '@/app/api/config/llamaparse'
import { getProjectQuota } from '@/app/api/config/quota'
import { requireUserId } from '@/lib/auth'
import { HttpError, readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'

export async function GET() {
  try {
    const userId = await requireUserId()
    const data = await getProjectQuota(userId)
    return sendJson({ data })
  } catch (error) {
    return sendError(error)
  }
}

export async function POST(request: Request) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
      throw new HttpError(415, '请使用 JSON 提交个人 Key')
    const input = keyInput.safeParse(await readJson(request))
    if (!input.success) throw new HttpError(400, '请填写有效的 LlamaCloud 项目 Key')
    const data = await savePersonalKey(userId, input.data.key)
    return sendJson({ data })
  } catch (error) {
    return sendError(error)
  }
}
