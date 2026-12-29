import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { readJson } from '@/lib/http'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { imports } from '@/app/ai/knowledge/import/server/imports'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    const { id } = await params
    const input = await readJson(request)
    const data = await imports.signPlan(userId, id, input)
    return sendJson({ data })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}
