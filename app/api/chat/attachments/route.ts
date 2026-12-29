import { auth } from '@clerk/nextjs/server'
import { ZodError } from 'zod'
import { boundedBody, HttpError } from '@/lib/http'
import { authorizeAttachments, attachmentLocation } from '@/app/ai/server/attachments'

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' }

export async function POST(request: Request) {
  const { userId } = await auth()
  if (!userId) return new Response('请先登录', { status: 401, headers })
  try {
    const body = await boundedBody(request, 32768)
    const tickets = await authorizeAttachments(userId, await body.json())
    return Response.json(tickets, { headers })
  } catch (error) {
    if (error instanceof HttpError) return new Response(error.message, { status: error.status, headers })
    if (error instanceof ZodError || error instanceof SyntaxError)
      return new Response('请检查附件类型和大小', { status: 400, headers })
    return new Response('暂时无法上传附件，请稍后重试', { status: 503, headers })
  }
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
