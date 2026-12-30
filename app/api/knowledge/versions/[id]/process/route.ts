import { RateLimitError, isRateLimited } from '@/app/ai/knowledge/server/usage'
import { knowledgeError } from '@/app/ai/knowledge/server/response'
import { z } from 'zod'
import { readJson, HttpError, requireSameOrigin } from '@/lib/http'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { retryDatabase } from '@/lib/db'
import { withImportTransaction, type ImportTx } from '@/app/ai/knowledge/server/documents'
import { canResume, progress, claim, release, checkClaim, id, type Version } from '@/app/ai/knowledge/server/versions'
import { dimensions, indexProfile } from '@/app/api/knowledge/search/profile'
import { embedDocuments } from '@/app/api/knowledge/search/embedding'

const batchSize = 16
const batch = z.object({ offset: z.number().int().nonnegative(), resume: z.boolean().optional() })

// 每次请求只处理当前一批。重复请求不会替浏览器启动下一批。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireSameOrigin(request)
    const userId = await requireUserId()
    const { id } = await params
    const { offset, resume } = batch.parse(await readJson(request))
    const data = await processVersion(userId, id, offset, resume)
    return sendJson({ data })
  } catch (error) {
    const response = sendError(knowledgeError(error))
    if (error instanceof RateLimitError && error.retryAfterMs) {
      response.headers.set('Retry-After', String(Math.ceil(error.retryAfterMs / 1000)))
    }
    return response
  }
}

// 每次请求只领取一批。文件和模型调用全部留在事务外。
async function processVersion(userId: string, versionId: string, offset: number, resume = false) {
  const task = await retryDatabase(() =>
    withImportTransaction(userId, async (tx) => {
      const v = await tx.version(id.parse(versionId))
      if (offset > v.completedChunks) throw new HttpError(409, '分片顺序不一致，请重新导入')
      if (v.status === 'ready' || v.status === 'superseded') return { v }
      if (!v.uploaded || !v.totalChunks) throw new HttpError(409, '请重新上传原件')
      if (v.indexProfile !== indexProfile) throw new HttpError(409, '索引配置已变更，请重新导入')
      // 只有用户主动续跑才能重启失败版本。迟到的旧批次只读取已提交进度。
      if (offset < v.completedChunks || (v.status === 'failed' && !resume)) return { v }
      if (!canResume(v)) throw new HttpError(409, '无法继续处理该版本')
      const now = Date.now()
      if (v.leaseUntil && +v.leaseUntil > now) {
        // 刷新前的请求可能仍在写入。等租约到期后再查原偏移，避免重复计算。
        if (resume) throw new RateLimitError('当前批次仍在处理中，请稍后重试', +v.leaseUntil - now)
        return { v }
      }
      if ((await tx.running(new Date(now))) >= 2) throw new RateLimitError('同时最多处理两份文档，请稍后重试')
      claim(v, now)
      v.status = 'indexing'
      await tx.save(v)
      const texts = await tx.batch(v, batchSize)
      return { v, texts }
    })
  )
  const { v, texts } = task
  if (!texts) return progress(v)
  const commit = (fn: (tx: ImportTx, current: Version) => Promise<void>) =>
    retryDatabase(() =>
      withImportTransaction(userId, async (tx) => {
        const current = await tx.version(v.id)
        // COMMIT 的回包可能丢失。进度已推进时直接返回，不能覆盖下一批的租约。
        if (current.completedChunks > offset) return progress(current)
        checkClaim(current, v.leaseId, Date.now())
        release(current)
        await fn(tx, current)
        await tx.save(current)
        return progress(current)
      })
    )
  try {
    const expected = Math.min(batchSize, v.totalChunks - v.completedChunks)
    if (!expected || texts.length !== expected) throw new HttpError(409, '文档片段不完整，请重新导入')
    // 单次请求独立记账，重复提交按已写入的偏移量去重。
    const usageId = `${v.id}:${Math.floor(v.completedChunks / batchSize)}:${v.leaseId}`
    const vectors = await embedDocuments(userId, texts, usageId)
    if (
      vectors.length !== expected ||
      vectors.some((vector) => vector.length !== dimensions || !vector.every(Number.isFinite) || !vector.some(Boolean))
    )
      throw new Error('invalid embeddings')
    return await commit(async (tx, current) => {
      await tx.persistBatch(current, vectors)
      current.completedChunks += vectors.length
      if (current.completedChunks === current.totalChunks) current.status = 'ready'
    })
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) throw error
    const limited = isRateLimited(error)
    const message =
      error instanceof HttpError ? error.message : limited ? '向量服务限流，请稍后重试' : '处理失败，请稍后重试'
    // 限流时先提交租约释放和原偏移，再向浏览器返回 429。等待期间不占用并发名额。
    const saved = await commit(async (_, current) => {
      current.status = limited ? 'pending' : 'failed'
      current.errorCode = message
    })
    if (limited) throw error instanceof HttpError ? error : new RateLimitError(message)
    return saved
  }
}
