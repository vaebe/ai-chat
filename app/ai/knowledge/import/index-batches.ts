import { retryDelay } from '@/lib/http'
import { ApiError } from '@/lib/request'
import { processBatch } from './api.ts'
import type { ImportResult, VersionProgress } from '../types.ts'

export type Checkpoint = Pick<VersionProgress, 'id' | 'completedChunks' | 'totalChunks'> & { documentId: string }
export type BatchProgress = Checkpoint & {
  retry?: { attempt: number; limit: number; at: number }
}

const delays = [5_000, 15_000, 30_000]

// 只重试明确拒绝本次请求的向量批次。超时或响应丢失时不能推断是否计费。
export async function indexBatches(
  checkpoint: Checkpoint,
  notify: (progress: BatchProgress) => void,
  resume: boolean
): Promise<ImportResult> {
  const { id, documentId, totalChunks } = checkpoint
  let offset = checkpoint.completedChunks
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(totalChunks) || offset >= totalChunks)
    throw new Error('分片进度无效，请刷新文档列表')
  let retries = 0
  while (offset < totalChunks) {
    const progress = { id, documentId, completedChunks: offset, totalChunks }
    notify(progress)
    let batch: VersionProgress
    try {
      batch = (await processBatch(id, offset, resume)).data
    } catch (error) {
      if (!(error instanceof ApiError) || (error.code !== 429 && error.statusCode !== 429)) throw error
      if (retries === delays.length) throw new Error(`已重试 ${retries} 次，向量服务仍繁忙，请稍后继续导入`)
      const ms = retryDelay(error.headers?.get('Retry-After')) ?? delays[retries]
      if (ms >= 86_400_000) throw new Error('等待时间超过分片保留期，请稍后检查文档状态')
      notify({ ...progress, retry: { attempt: ++retries, limit: delays.length, at: Date.now() + ms } })
      await new Promise((resolve) => setTimeout(resolve, ms))
      continue
    }
    if (batch.status === 'failed') throw new Error(batch.error || '向量化失败，请稍后继续导入')
    if (batch.status === 'indexing' && batch.completedChunks === offset)
      throw new Error('当前批次仍在处理中，请稍后查看进度')
    if (
      batch.id !== id ||
      batch.totalChunks !== totalChunks ||
      !Number.isSafeInteger(batch.completedChunks) ||
      batch.completedChunks <= offset ||
      batch.completedChunks > totalChunks ||
      (batch.completedChunks === totalChunks
        ? batch.status !== 'ready'
        : batch.status !== 'indexing' && batch.status !== 'pending')
    )
      throw new Error('文档处理进度异常，请刷新文档列表')
    offset = batch.completedChunks
    retries = 0
    resume = false
  }
  return { versionId: id, documentId, status: 'ready', unchanged: false, totalChunks, completedChunks: offset }
}
