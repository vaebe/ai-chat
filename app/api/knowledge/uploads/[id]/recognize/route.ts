import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { requireUserId } from '@/lib/auth'
import { sendError } from '@/lib/response'
import { requireSameOrigin } from '@/lib/http'
import { recognizeUpload } from '../../recognize'
import { CloudParseError, UnconfirmedSubmission } from '../../cloud'

export const maxDuration = 300

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  try {
    requireSameOrigin(request)
    const userId = await requireUserId()
    const data = await recognizeUpload(userId, id)
    // 长文档分段传输，Worker 收齐后按普通 JSON 读取。
    const body = JSON.stringify({ code: 0, msg: '成功', data })
    return new Response(new Blob([body]).stream(), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }
    })
  } catch (error) {
    if (error instanceof CloudParseError && error.usage) return sendError(error, { usage: error.usage })
    if (error instanceof UnconfirmedSubmission) return sendError(error, { retryable: false })
    return sendError(knowledgeError(error, '识别任务暂时不可用，请重试', id))
  }
}
