import { z } from 'zod'
import { readJson, HttpError, requireSameOrigin } from '@/lib/http'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { retryDatabase } from '@/lib/db'
import { RateLimitError, isRateLimited } from '@/app/ai/knowledge/server/usage'
import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { withImportTransaction } from '@/app/api/knowledge/documents'
import {
  id,
  claim,
  progress,
  indexBatchSize,
  advanceIndexBatch,
  interruptIndexBatch,
  type Version
} from '@/app/api/knowledge/versions'
import { embeddingBatchSize } from '@/app/api/knowledge/search/profile'
import { embedDocuments } from '@/app/api/knowledge/search/embedding'

const input = z.object({ offset: z.number().int().nonnegative(), resume: z.boolean().optional() })

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireSameOrigin(request)
    const userId = await requireUserId()
    const versionId = id.parse((await params).id)
    const { offset, resume } = input.parse(await readJson(request))
    const batch = await claimIndexBatch(userId, versionId, offset, resume)
    if (!batch.texts) return sendJson({ data: progress(batch.version) })

    // 向量请求放在两次事务之间，数据库重试时只重做读写。
    try {
      if (batch.texts.length !== batch.count) throw new HttpError(409, '文档片段不完整，请重新导入')
      const vectors = await embedDocuments(userId, batch.texts, batch.usageId)
      return sendJson({ data: await commitIndexBatch(batch.version, vectors) })
    } catch (error) {
      return sendJson({ data: await recordIndexFailure(batch.version, error) })
    }
  } catch (error) {
    const response = sendError(knowledgeError(error))
    if (error instanceof RateLimitError && error.retryAfterMs) {
      response.headers.set('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
    }
    return response
  }
}

function claimIndexBatch(userId: string, versionId: string, offset: number, resume = false) {
  return retryDatabase(() =>
    withImportTransaction(userId, async (tx) => {
      const version = await tx.version(versionId)
      const count = indexBatchSize(version, offset, resume)
      if (!count) return { version }
      const now = Date.now()
      if (version.leaseUntil && +version.leaseUntil > now) {
        // 刷新前的请求可能仍在写入。等租约到期后再查原偏移，避免重复计算。
        if (resume) throw new RateLimitError('当前批次仍在处理中，请稍后重试', +version.leaseUntil - now)
        return { version }
      }
      if ((await tx.running(new Date(now))) >= 2) throw new RateLimitError('同时最多处理两份文档，请稍后重试')
      claim(version, now)
      version.status = 'indexing'
      await tx.saveProgress(version)
      const texts = await tx.batch(version, count)
      const usageId = `${version.id}:${Math.floor(offset / embeddingBatchSize)}:${version.leaseId}`
      return { version, texts, count, usageId }
    })
  )
}

function commitIndexBatch(claimed: Version, vectors: number[][]) {
  return retryDatabase(() =>
    withImportTransaction(claimed.userId, async (tx) => {
      const current = await tx.version(claimed.id)
      // COMMIT 的回包可能丢失。已提交的批次不能覆盖下一批的租约。
      if (current.completedChunks > claimed.completedChunks) return progress(current)
      const next = advanceIndexBatch(current, claimed, vectors.length, Date.now())
      await tx.persistBatch(current, vectors)
      if (next.status === 'ready') return tx.publishVersion(next)
      return tx.saveProgress(next)
    })
  )
}

async function recordIndexFailure(claimed: Version, error: unknown) {
  const limited = isRateLimited(error)
  const message =
    error instanceof HttpError ? error.message : limited ? '向量服务限流，请稍后重试' : '处理失败，请稍后重试'
  const saved = await retryDatabase(() =>
    withImportTransaction(claimed.userId, async (tx) => {
      const current = await tx.version(claimed.id)
      const next = interruptIndexBatch(current, claimed, limited ? 'pending' : 'failed', message)
      return next ? tx.saveProgress(next) : progress(current)
    })
  )
  // 限流时先提交租约释放和原偏移，再向浏览器返回 429。等待期间不占用并发名额。
  if (limited && saved.completedChunks === claimed.completedChunks)
    throw error instanceof HttpError ? error : new RateLimitError(message)
  return saved
}
