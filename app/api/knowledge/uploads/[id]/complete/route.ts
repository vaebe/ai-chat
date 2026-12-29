import { boundedBody } from '@/lib/http'
import { respond } from '@/app/ai/knowledge/server/response'
import { imports } from '@/app/ai/knowledge/import/server/imports'

import { browserResultBytes } from '@/app/ai/knowledge/import/limits'

export const maxDuration = 300

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return respond(async (userId) => {
    const payload = await (await boundedBody(request, browserResultBytes)).json()
    return imports.complete(userId, id, payload)
  })
}
