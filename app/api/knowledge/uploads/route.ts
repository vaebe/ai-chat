import { boundedBody } from '@/lib/http'
import { respond } from '@/app/ai/knowledge/server/response'
import { imports } from '@/app/ai/knowledge/import/server/imports'

export function POST(request: Request) {
  return respond(async (userId) => {
    const body = await boundedBody(request, 16 * 1024)
    return imports.authorize(userId, await body.json())
  })
}
