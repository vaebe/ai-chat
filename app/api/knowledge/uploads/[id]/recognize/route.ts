import { authorized } from '@/app/ai/knowledge/server/response'
import { imports } from '@/app/ai/knowledge/import/server/imports'
import { CloudParseError } from '@/app/ai/knowledge/import/server/cloud'

export const maxDuration = 300

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  let usage: CloudParseError['usage'] | undefined
  const result = await authorized((userId) =>
    imports.recognize(userId, id).catch((error: unknown) => {
      if (error instanceof CloudParseError) usage = error.usage
      throw error
    })
  )
  // 长文档可能超过普通响应体限制。分段写出，Worker 收齐后再校验并切片。
  const bytes = new TextEncoder().encode(JSON.stringify({ ...result, usage }))
  let start = 0
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(bytes.subarray(start, start + 65536))
      start += 65536
      if (start >= bytes.length) controller.close()
    }
  })
  return new Response(stream, {
    status: result.code || 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }
  })
}
