import { logFailure } from '@/lib/log'
import { ZodError } from 'zod'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { auth } from '@clerk/nextjs/server'
import { readJson, HttpError } from '@/lib/http'
import { authorizeAttachments, attachmentLocation } from '@/app/ai/server/attachments'

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' }

export async function POST(request: Request) {
  let response: Response
  try {
    const userId = await requireUserId()
    const input = await readJson(request)
    const data = await authorizeAttachments(userId, input)
    response = sendJson({ data })
  } catch (error) {
    if (error instanceof HttpError) response = sendError(error)
    else if (error instanceof ZodError) response = sendError(new HttpError(400, '请检查附件类型和大小'))
    else {
      logFailure('附件上传授权', error)
      response = sendError(new HttpError(503, '暂时无法上传附件，请稍后重试'))
    }
  }
  response.headers.set('Referrer-Policy', 'no-referrer')
  return response
}

export async function GET(request: Request) {
  const { userId } = await auth()
  if (!userId) return new Response(null, { status: 401, headers })
  try {
    const { pathname, search } = new URL(request.url)
    const location = await attachmentLocation(userId, pathname + search)
    return new Response(null, { status: 307, headers: { ...headers, Location: location } })
  } catch (error) {
    return new Response(null, { status: error instanceof HttpError ? error.status : 503, headers })
  }
}
