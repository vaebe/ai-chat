import { requireUserId } from '@/lib/auth'
import { readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { documentConfirmation, removeResource } from '@/app/api/knowledge/bases'
import { knowledgeError } from '@/app/api/knowledge/response'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const { id } = await params
    const expected = documentConfirmation.parse(await readJson(request))
    await removeResource(userId, id, { kind: 'document', expected })
    return sendJson({ data: null })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}
