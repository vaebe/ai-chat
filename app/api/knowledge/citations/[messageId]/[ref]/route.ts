import { readCitation } from '@/app/ai/knowledge/server/citations'
import { respond } from '@/app/ai/knowledge/server/response'

export async function GET(_request: Request, { params }: { params: Promise<{ messageId: string; ref: string }> }) {
  const { messageId, ref } = await params
  return respond((userId) => readCitation(userId, messageId, ref))
}
