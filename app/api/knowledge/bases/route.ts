import { randomUUID } from 'node:crypto'
import { requireUserId } from '@/lib/auth'
import { sql } from '@/lib/db'
import { readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { baseInput, listBases } from '@/app/api/knowledge/bases'
import { knowledgeError } from '@/app/api/knowledge/response'

export async function GET() {
  try {
    const userId = await requireUserId()
    return sendJson({ data: await listBases(userId) })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}

export async function POST(request: Request) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const { name, description } = baseInput.parse(await readJson(request))
    await sql('INSERT INTO knowledge_base (id,"userId",name,description) VALUES ($1,$2,$3,$4)', [
      randomUUID(),
      userId,
      name,
      description
    ])
    return sendJson({ data: null })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}
