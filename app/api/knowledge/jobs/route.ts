import { HttpError } from '@/lib/http'
import { sendJson, sendError } from '@/lib/response'
import { timingSafeEqual } from 'node:crypto'
import { runChatMaintenance } from '@/app/api/chat/maintenance'
import { runKnowledgeMaintenance } from '@/app/api/knowledge/jobs'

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
  try {
    if (!authorized(request)) throw new HttpError(401, '维护凭据无效')
    // 两边都等到完成，避免一边出错时另一边随函数退出被打断。
    const [knowledge, chat] = await Promise.allSettled([runKnowledgeMaintenance(), runChatMaintenance()])
    if (knowledge.status === 'rejected' || chat.status === 'rejected') {
      return sendError(new HttpError(503, '维护任务未完成'), {
        knowledge: knowledge.status === 'fulfilled' ? knowledge.value : { status: 'failed' },
        chat: chat.status === 'fulfilled' ? chat.value : { status: 'failed' }
      })
    }
    const data = { ...knowledge.value, chatAttachments: chat.value }
    return sendJson({ data })
  } catch (error) {
    return sendError(error)
  }
}

export { POST as GET }
