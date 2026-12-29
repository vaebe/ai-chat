import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { requireUserId } from '@/lib/auth'
import { sendError } from '@/lib/response'
import { imports } from '@/app/ai/knowledge/import/server/imports'
import { CloudParseError, UnconfirmedSubmission } from '@/app/ai/knowledge/import/server/cloud'

export const maxDuration = 300

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  try {
    const userId = await requireUserId()
    const data = await imports.recognize(userId, id)
    // 长文档分段传输，Worker 收齐后按普通 JSON 读取。
    const body = JSON.stringify({ code: 0, msg: '成功', data })
    return new Response(new Blob([body]).stream(), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }
    })
  } catch (error) {
    if (error instanceof CloudParseError) return sendError(error, { usage: error.usage })
    if (error instanceof UnconfirmedSubmission) return sendError(error, { retryable: false })
    return sendError(knowledgeError(error, '识别任务暂时不可用，请重试', id))
  }
}
