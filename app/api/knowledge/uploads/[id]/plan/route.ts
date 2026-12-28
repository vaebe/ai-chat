import { boundedBody } from '@/lib/http'
import { respond } from '@/app/ai/knowledge/server/response'
import { imports } from '@/app/ai/knowledge/import/server/imports'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return respond(async (userId) => imports.signPlan(userId, id, await (await boundedBody(request, 1024)).json()))
}
