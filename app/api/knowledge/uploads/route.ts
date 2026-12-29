import { readJson } from '@/lib/http'
import { respond } from '@/app/ai/knowledge/server/response'
import { imports } from '@/app/ai/knowledge/import/server/imports'

export function POST(request: Request) {
  return respond(async (userId) => imports.authorize(userId, await readJson(request)))
}
