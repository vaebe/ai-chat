import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { readJson } from '@/lib/http'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { imports } from '@/app/ai/knowledge/import/server/imports'

export const maxDuration = 300

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    const { id } = await params
    const payload = await readJson(request)
    const data = await imports.complete(userId, id, payload)
    return sendJson({ data })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}
