import { readCandidate } from '@/app/ai/knowledge/server/citations'
import { respond } from '@/app/ai/knowledge/server/response'

export async function GET(_request: Request, { params }: { params: Promise<{ messageId: string; chunkId: string }> }) {
  const { messageId, chunkId } = await params
  return respond((userId) => readCandidate(userId, messageId, chunkId))
}
