import { savePersonalKey } from '@/app/ai/config/server/llamaparse'
import { getProjectQuota } from '@/app/ai/config/server/quota'
import { respond } from '@/app/ai/knowledge/server/response'
import { readJson, HttpError } from '@/lib/http'

export function GET() {
  return respond(getProjectQuota)
}

// 开发模式可能记录 Server Action 参数，含 Key 的唯一写入入口只接收同源 JSON。
export function POST(request: Request) {
  return respond(async (userId) => {
    const url = new URL(request.url)
    const host = request.headers.get('host') ?? url.host
    if (request.headers.get('origin') !== `${url.protocol}//${host}`) throw new HttpError(403, '请求来源无效')
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
      throw new HttpError(415, '请使用 JSON 提交个人 Key')
    const input = await readJson(request)
    const key = input && typeof input === 'object' && 'key' in input ? input.key : ''
    return savePersonalKey(userId, typeof key === 'string' ? key : '')
  })
}
