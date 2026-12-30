import { z } from 'zod'
import { requireUserId } from '@/lib/auth'
import { transaction } from '@/lib/db'
import { HttpError, readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { saveScope, scopeInput } from '@/app/api/_shared/conversation-knowledge'

const update = scopeInput.extend({ expectedRevision: z.number().int().nonnegative() })

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const { id } = await params
    if (!id.trim() || id.length > 128) throw new HttpError(400, '对话参数错误')
    const input = update.safeParse(await readJson(request))
    if (!input.success) throw new HttpError(400, '请选择一个知识库或清空选择，并提交当前版本')
    const { baseId, expectedRevision } = input.data
    const data = await transaction((q) => saveScope(q, userId, id, baseId, expectedRevision))
    return sendJson({ data })
  } catch (error) {
    return sendError(error)
  }
}
