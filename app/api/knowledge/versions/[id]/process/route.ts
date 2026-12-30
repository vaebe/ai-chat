import { RateLimitError, isRateLimited } from '@/lib/rate-limit'
import { knowledgeError } from '@/app/api/knowledge/response'
import type { z } from 'zod'
import { readJson, HttpError, requireSameOrigin } from '@/lib/http'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { retryDatabase } from '@/lib/db'
import { withImportTransaction } from '@/app/api/knowledge/documents'
import {
  id,
  claim,
  progress,
  claimBatchSize,
  resumeWhileBusy,
  processInput,
  advanceIndexBatch,
  interruptIndexBatch,
  type Version
} from '@/app/api/knowledge/versions'
import { embeddingBatchSize, embeddingModel } from '@/app/api/knowledge/search/profile'
import { DocumentEmbeddingRateLimitError, embedDocuments } from '@/app/api/knowledge/search/embedding'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  let requestId: string | undefined
  try {
    requireSameOrigin(request)
    const userId = await requireUserId()
    const versionId = id.parse((await params).id)
    const input = processInput.parse(await readJson(request))
    requestId = versionId + '/' + input.offset
    const batch = await claimIndexBatch(userId, versionId, input)
    if (batch.busy) throw new RateLimitError('同时最多处理两份文档，请稍后重试')
    if (!batch.texts) return sendJson({ data: progress(batch.version) })

    // 向量请求放在两次事务之间，数据库重试时只重做读写。
    let data
    try {
      if (batch.texts.length !== batch.count) throw new HttpError(409, '文档片段不完整，请重新导入')
      const vectors = await embedDocuments(userId, batch.texts, batch.usageId)
      data = await commitIndexBatch(batch.version, vectors)
    } catch (error) {
      data = await recordIndexFailure(batch.version, error)
    }
    console.info(
      '导入批次',
      JSON.stringify({ requestId, usageId: batch.usageId, status: data.status, completedChunks: data.completedChunks })
    )
    return sendJson({ data })
  } catch (error) {
    if (!isRateLimited(error)) return sendError(knowledgeError(error))
    const source =
      error instanceof DocumentEmbeddingRateLimitError
        ? 'gateway'
        : error instanceof RateLimitError
          ? 'local'
          : undefined
    console.info('导入限流', JSON.stringify({ requestId, source, model: embeddingModel }))
    const response = sendError(knowledgeError(error), { source, model: embeddingModel })
    if (error instanceof RateLimitError && error.retryAfterMs) {
      response.headers.set('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
    }
    return response
  }
}

function claimIndexBatch(userId: string, versionId: string, input: z.infer<typeof processInput>) {
  const usagePrefix = versionId + ':' + Math.floor(input.offset / embeddingBatchSize) + ':'
  return retryDatabase(() =>
    withImportTransaction(userId, async (tx) => {
      const version = await tx.version(versionId)
      // 过期租约不能证明上次没有计费。只在原偏移重发时查本批最近的预占。
      const lastUsage =
        !input.resume && input.offset === version.completedChunks && (input.autoRetry || version.leaseId)
          ? await tx.latestBatchUsage(usagePrefix)
          : null
      const now = Date.now()
      const count = claimBatchSize(version, input, now, lastUsage)
      if (!count) return { version }
      if ((await tx.running(new Date(now))) >= 2) {
        // 只有首个请求带 resume。先提交旧暂停标记的清除，再返回 429，让自动重发能识别新的暂停。
        const waiting = resumeWhileBusy(version, input)
        if (waiting) await tx.saveProgress(waiting)
        return { busy: true as const }
      }
      claim(version, now)
      version.status = 'indexing'
      await tx.saveProgress(version)
      const texts = await tx.batch(version, count)
      return { version, texts, count, usageId: usagePrefix + version.leaseId }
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
      const next = interruptIndexBatch(current, claimed, limited ? 'pending' : 'failed', limited ? null : message)
      return next ? tx.saveProgress(next) : progress(current)
    })
  )
  // 限流时先提交租约释放和原偏移，再向浏览器返回 429。等待期间不占用并发名额。
  if (limited && saved.status === 'pending' && saved.completedChunks === claimed.completedChunks)
    throw error instanceof HttpError ? error : new RateLimitError(message)
  return saved
}
