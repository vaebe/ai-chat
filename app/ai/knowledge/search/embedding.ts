import 'server-only'
import { gateway } from '@ai-sdk/gateway'
import { embedMany } from 'ai'
import { embeddingModel, dimensions } from './profile.ts'
import { isRateLimited, reserveUsage, settleUsage, type UsageKey } from '../server/usage.ts'
import type { QueryGuard } from './retrieval.ts'
import { retryDatabase } from '@/lib/db'
import { HttpError } from '@/lib/http'

export function normalizeVectors(vectors: number[][], count: number, size = dimensions) {
  if (vectors.length !== count) throw new Error('向量数量不符')
  return vectors.map((v) => {
    if (v.length !== size || !v.every(Number.isFinite)) throw new Error('向量格式错误')
    const norm = Math.hypot(...v)
    if (!norm || !Number.isFinite(norm)) throw new Error('向量长度无效')
    return v.map((n) => n / norm)
  })
}

// Gateway 将原始 HTTP 错误放进 cause。只提取供应商返回的等待提示。
function retryAfterMs(error: unknown) {
  type HttpError = { responseHeaders?: Record<string, string> }
  const failure = error as HttpError & { cause?: HttpError }
  const value = (failure.responseHeaders?.['retry-after'] ?? failure.cause?.responseHeaders?.['retry-after'])?.trim()
  if (!value) return
  const now = Date.now()
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now
  if (delay > 0 && Number.isFinite(new Date(now + delay).getTime())) return delay
}

async function embedBatch(key: UsageKey, values: string[], guard?: QueryGuard) {
  if (values.length < 1 || values.length > 16 || values.some((v) => !v.trim())) throw new HttpError(400, '向量输入无效')
  await retryDatabase(() => reserveUsage(key, values.length * 2048))
  let tokens: number | undefined
  let rejected = false
  let submitted = false
  try {
    // 等待额度期间可能已停止，或补全追问所用的历史来源已删除。
    guard?.signal?.throwIfAborted()
    if (guard) await guard.check()
    guard?.signal?.throwIfAborted()
    const timeout = AbortSignal.timeout(30000)
    const taskType = key.operation === 'import' ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY'
    submitted = true
    const result = await embedMany({
      model: gateway.embeddingModel(embeddingModel),
      dimensions,
      values,
      providerOptions: { google: { taskType }, gateway: { only: ['google'] } },
      maxRetries: 0,
      maxParallelCalls: 1,
      abortSignal: guard?.signal ? AbortSignal.any([guard.signal, timeout]) : timeout
    })
    tokens = result.usage.tokens
    if (result.warnings.length) throw new Error('向量配置未生效')
    return normalizeVectors(result.embeddings, values.length)
  } catch (error) {
    if (!submitted) throw error
    if (isRateLimited(error)) {
      rejected = true
      throw Object.assign(new HttpError(429, '向量服务繁忙，请稍后重试'), {
        statusCode: 429,
        retryAfterMs: retryAfterMs(error)
      })
    }
    // SDK 异常可能包含分片原文，只记录错误类型和状态码。
    const causes = []
    for (let cause = error; cause instanceof Error && causes.length < 4; cause = cause.cause) {
      causes.push({
        type: cause.name,
        status: 'statusCode' in cause ? cause.statusCode : undefined,
        code: 'code' in cause ? cause.code : undefined
      })
    }
    console.error('向量请求失败', key.operation, JSON.stringify(causes))
    throw new HttpError(503, '向量服务暂不可用')
  } finally {
    await retryDatabase(() => settleUsage(key, tokens, !submitted || rejected))
  }
}

export function embedDocuments(userId: string, texts: string[], batchId: string) {
  return embedBatch({ userId, operation: 'import', requestId: batchId }, texts)
}
export async function embedQuery(userId: string, question: string, requestId: string, guard?: QueryGuard) {
  const [vector] = await embedBatch({ userId, operation: 'query', requestId }, [question], guard)
  return vector
}
