import { savePersonalKey } from '@/app/ai/config/server/llamaparse'
import { getProjectQuota } from '@/app/ai/config/server/quota'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { readJson, HttpError } from '@/lib/http'

export async function GET() {
  try {
    const userId = await requireUserId()
    const data = await getProjectQuota(userId)
    return sendJson({ data })
  } catch (error) {
    return sendError(error)
  }
}

// 开发模式可能记录 Server Action 参数，含 Key 的唯一写入入口只接收同源 JSON。
export async function POST(request: Request) {
  try {
    const userId = await requireUserId()
    const url = new URL(request.url)
    const host = request.headers.get('host') ?? url.host
    if (request.headers.get('origin') !== `${url.protocol}//${host}`) throw new HttpError(403, '请求来源无效')
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
      throw new HttpError(415, '请使用 JSON 提交个人 Key')
    const input = await readJson(request)
    const key = input && typeof input === 'object' && 'key' in input ? input.key : ''
    const data = await savePersonalKey(userId, typeof key === 'string' ? key : '')
    return sendJson({ data })
  } catch (error) {
    return sendError(error)
  }
}
