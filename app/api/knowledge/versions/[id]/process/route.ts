import { z } from 'zod'
import { boundedBody } from '@/lib/http'
import { respond } from '@/app/ai/knowledge/server/response'
import { imports } from '@/app/ai/knowledge/import/server/imports'

const batch = z.object({ offset: z.number().int().nonnegative(), resume: z.boolean().optional() })

// 每次请求只处理当前一批。重复请求不会替浏览器启动下一批。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return respond(async (userId) => {
    const { offset, resume } = batch.parse(await (await boundedBody(request, 1024)).json())
    return imports.processVersion(userId, id, offset, resume)
  })
}
