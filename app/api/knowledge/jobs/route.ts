import { timingSafeEqual } from 'node:crypto'
import { runChatMaintenance } from '@/app/ai/server/maintenance'
import { runMaintenance } from '@/app/ai/knowledge/server/jobs'

export const maxDuration = 300

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET
  if (
    !secret?.trim() ||
    !['GET', 'POST'].includes(request.method) ||
    new URL(request.url).pathname !== '/api/knowledge/jobs'
  )
    return false
  const expected = Buffer.from('Bearer ' + secret)
  const received = Buffer.from(request.headers.get('authorization') ?? '')
  return received.length === expected.length && timingSafeEqual(received, expected)
}

export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store' }
  if (!authorized(request)) return new Response(null, { status: 401, headers })
  // 两边都等到完成，避免一边出错时另一边随函数退出被打断。
  const [knowledge, chat] = await Promise.allSettled([runMaintenance(), runChatMaintenance()])
  if (knowledge.status === 'rejected' || chat.status === 'rejected') return new Response(null, { status: 503, headers })
  return Response.json({ ...knowledge.value, chatAttachments: chat.value }, { headers })
}

export { POST as GET }
