import { z } from 'zod'
import { requireUserId } from '@/lib/auth'
import { retryDatabase } from '@/lib/db'
import { readJson, requireSameOrigin } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { withImportTransaction } from '@/app/api/knowledge/documents'
import { knowledgeError } from '@/app/api/knowledge/response'
import { id, pauseIndexBatch, progress } from '@/app/api/knowledge/versions'

const input = z.strictObject({ offset: z.number().int().nonnegative() })

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireSameOrigin(request)
    const userId = await requireUserId()
    const versionId = id.parse((await params).id)
    const { offset } = input.parse(await readJson(request))
    const data = await retryDatabase(() =>
      withImportTransaction(userId, async (tx) => {
        const current = await tx.version(versionId)
        const paused = pauseIndexBatch(current, offset, Date.now())
        return paused ? tx.saveProgress(paused) : progress(current)
      })
    )
    console.info(
      '确认导入暂停',
      JSON.stringify({ versionId, offset, status: data.status, completedChunks: data.completedChunks })
    )
    return sendJson({ data })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}
