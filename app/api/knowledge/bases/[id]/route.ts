import { requireUserId } from '@/lib/auth'
import { sql } from '@/lib/db'
import { missing, readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { availableCloudSource } from '@/app/api/config/llamaparse'
import { baseDetails, baseInput } from '@/app/api/knowledge/bases'
import { knowledgeError } from '@/app/api/knowledge/response'
import { id } from '@/app/ai/knowledge/server/versions'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    const details = await baseDetails(userId, (await params).id)
    return sendJson({ data: { ...details, pdfCloud: await availableCloudSource(userId) } })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const baseId = id.parse((await params).id)
    const { name, description } = baseInput.parse(await readJson(request))
    const [updated] = await sql(
      'UPDATE knowledge_base SET name=$3,description=$4,"updatedAt"=now() WHERE id=$1 AND "userId"=$2 AND "deletedAt" IS NULL RETURNING id',
      [baseId, userId, name, description]
    )
    if (!updated) missing()
    return sendJson({ data: null })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}
