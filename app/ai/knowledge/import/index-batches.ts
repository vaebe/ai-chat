import { isRateLimited, withRateLimitRetry } from '@/lib/rate-limit'
import { ApiError } from '@/lib/request'
import { pauseBatch, processBatch } from './api.ts'
import type { VersionProgress } from '../types.ts'

export type Checkpoint = Pick<VersionProgress, 'id' | 'completedChunks' | 'totalChunks'> & { documentId: string }

export function batchRequest(offset: number, resumeOffset: number | undefined, attempt: number) {
  if (attempt) return { offset, autoRetry: true }
  return offset === resumeOffset ? { offset, resume: true } : { offset }
}

const pauseMessages = {
  gateway: '向量服务限流，导入已暂停',
  local: '导入任务繁忙，导入已暂停',
  unknown: '导入已暂停'
}
type Source = keyof typeof pauseMessages

function limitDetails(error: unknown): { source: Source; model: string } {
  const data = error instanceof ApiError ? error.data : undefined
  if (!data || typeof data !== 'object') return { source: 'unknown', model: 'unknown' }
  return {
    source: 'source' in data && (data.source === 'gateway' || data.source === 'local') ? data.source : 'unknown',
    model: 'model' in data && typeof data.model === 'string' ? data.model : 'unknown'
  }
}

export function batchOutcome(current: Checkpoint, batch: VersionProgress, pauseSource?: Source) {
  const { completedChunks, totalChunks, status } = batch
  if (
    batch.id !== current.id ||
    totalChunks !== current.totalChunks ||
    !Number.isSafeInteger(completedChunks) ||
    completedChunks < current.completedChunks ||
    completedChunks > totalChunks
  )
    throw new Error('文档处理进度异常，请刷新文档列表')
  if (status === 'failed' || status === 'paused') {
    const paused = status === 'paused'
    const source = completedChunks === current.completedChunks ? pauseSource : undefined
    return {
      progress: { ...current, completedChunks },
      paused,
      canResume: !!batch.resume,
      error: paused ? pauseMessages[source ?? 'unknown'] : batch.error || '向量化失败，请稍后继续导入'
    }
  }
  if (status === 'ready' && completedChunks === totalChunks) return
  if (pauseSource) throw new Error('未确认导入暂停，请刷新文档列表核对进度')
  if (status === 'indexing' && completedChunks === current.completedChunks)
    throw new Error('当前批次仍在处理中，请稍后查看进度')
  if (
    completedChunks === current.completedChunks ||
    completedChunks === totalChunks ||
    (status !== 'indexing' && status !== 'pending')
  )
    throw new Error('文档处理进度异常，请刷新文档列表')
}

export type ImportStop = NonNullable<ReturnType<typeof batchOutcome>>

// 只有服务端确认偏移推进后才换批，重新分配次数和等待时间。
export async function indexBatches(checkpoint: Checkpoint, notify: (progress: Checkpoint) => void, resume: boolean) {
  const { id, totalChunks } = checkpoint
  let offset = checkpoint.completedChunks
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(totalChunks) || offset >= totalChunks)
    throw new Error('分片进度无效，请刷新文档列表')
  const resumeOffset = resume ? offset : undefined
  while (offset < totalChunks) {
    const progress = { ...checkpoint, completedChunks: offset }
    notify(progress)
    let attempt = 0
    const diagnostics = { entry: 'import', model: 'unknown', requestId: id + '/' + offset, source: 'unknown' as Source }
    let batch: VersionProgress
    let pauseSource: Source | undefined
    try {
      const result = await withRateLimitRetry(
        () =>
          processBatch(id, batchRequest(offset, resumeOffset, attempt)).catch((error) => {
            Object.assign(diagnostics, limitDetails(error))
            throw error
          }),
        {
          maxRetries: 5,
          maxTotalWaitMs: 90_000,
          diagnostics,
          onRetry: (retry) => {
            attempt = retry.attempt
          }
        }
      )
      batch = result.data
    } catch (error) {
      if (!isRateLimited(error)) throw error
      pauseSource = diagnostics.source
      // 最后一次仍为 429。只确认暂停，不再提交向量请求。
      const saved = await pauseBatch(id, offset).catch(() => {
        throw new Error('未确认导入暂停，请刷新文档列表核对进度')
      })
      batch = saved.data
    }
    const stopped = batchOutcome(progress, batch, pauseSource)
    if (stopped) return stopped
    offset = batch.completedChunks
  }
}
