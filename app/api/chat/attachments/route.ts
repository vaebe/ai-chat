import { logFailure } from '@/lib/log'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { readJson, HttpError, requireSameOrigin } from '@/lib/http'
import { uploadInput } from '@/app/ai/message-parts'
import { authorizeAttachments, attachmentLocation } from '../attachments.ts'

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' }

export async function POST(request: Request) {
  let response: Response
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const input = uploadInput.safeParse(await readJson(request))
    if (!input.success) throw new HttpError(400, '请检查附件类型和大小')
    const data = await authorizeAttachments(userId, input.data)
    response = sendJson({ data })
  } catch (error) {
    if (error instanceof HttpError) response = sendError(error)
    else {
      logFailure('附件上传授权', error)
      response = sendError(new HttpError(503, '暂时无法上传附件，请稍后重试'))
    }
  }
  response.headers.set('Referrer-Policy', 'no-referrer')
  return response
}

export async function GET(request: Request) {
  try {
    const userId = await requireUserId()
    const { pathname, search } = new URL(request.url)
    const location = await attachmentLocation(userId, pathname + search)
    return new Response(null, { status: 307, headers: { ...headers, Location: location } })
  } catch (error) {
    return new Response(null, { status: error instanceof HttpError ? error.status : 503, headers })
  }
}
