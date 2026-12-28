import { runChatMaintenance } from '@/app/ai/server/maintenance'
import { workerAuthorized, runMaintenance } from '@/app/ai/knowledge/server/jobs'

export const maxDuration = 300

export async function POST(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store' }
  if (!workerAuthorized(request, process.env.CRON_SECRET)) return new Response(null, { status: 401, headers })
  // 两边都等到完成，避免一边出错时另一边随函数退出被打断。
  const [knowledge, chat] = await Promise.allSettled([runMaintenance(), runChatMaintenance()])
  if (knowledge.status === 'rejected' || chat.status === 'rejected') return new Response(null, { status: 503, headers })
  return Response.json({ ...knowledge.value, chatAttachments: chat.value }, { headers })
}

export { POST as GET }
