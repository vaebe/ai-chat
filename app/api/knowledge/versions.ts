import 'server-only'
import type { Query } from '@/lib/db'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { HttpError } from '@/lib/http'
import { RateLimitError } from '@/lib/rate-limit'
import type { CloudSource, PdfSelection } from '@/app/ai/knowledge/import/pdf'
import type { ImportResult, KnowledgeCitation, VersionProgress } from '@/app/ai/knowledge/types'
import { embeddingBatchSize, indexProfile } from '@/app/api/knowledge/search/profile'

export const id = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[\w-]+$/)
export const metadata = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine((value) => !/[\p{Cc}\\/]/u.test(value)),
  baseId: id,
  requestId: id,
  documentId: id.optional()
})

export const processInput = z
  .strictObject({
    offset: z.number().int().nonnegative(),
    resume: z.boolean().optional(),
    autoRetry: z.boolean().optional()
  })
  .refine(({ resume, autoRetry }) => !(resume && autoRetry))

export const preparation = z.enum(['worker', 'worker-cloud'])
export type Version = Pick<VersionProgress, 'id' | 'version' | 'totalChunks' | 'completedChunks'> & {
  status: Exclude<VersionProgress['status'], 'paused'>
  userId: string
  documentId: string
  name: string
  requestId: string
  digest: string
  size: number
  indexProfile: string
  objectKey: string
  uploaded: boolean
  preparation: z.infer<typeof preparation>
  cloudSource: CloudSource | null
  cloudKeyHash: string | null
  pdfSelection: PdfSelection | null
  leaseId: string | null
  leaseUntil: Date | null
  errorCode: string | null
  createdAt: Date
  uploadUntil: Date | null
}

export const uploadLifetime = 24 * 60 * 60_000
export const importPaused = 'import_paused'
function isPaused(v: Version) {
  return v.status === 'pending' && v.errorCode === importPaused
}

export function importResult(v: Version, unchanged: boolean): ImportResult {
  return {
    documentId: v.documentId,
    versionId: v.id,
    status: isPaused(v) ? 'paused' : v.status,
    unchanged,
    totalChunks: v.totalChunks,
    completedChunks: v.completedChunks
  }
}

export function pendingUpload(v: Version) {
  if (v.uploaded || v.status !== 'uploading' || !v.uploadUntil || +v.uploadUntil <= Date.now() || v.leaseId)
    throw new HttpError(409, '上传已结束或过期，请检查文档状态')
  return v
}

export const unconfirmedCloudMessage = '云端提交结果尚未确认，请先核对，避免重复扣费'

// 云端还没有提交记录时，只有同一标签页保留的识别进度能确认原件已经上传。
export function canReuseCloudUpload(
  state: { jobId: string | null; staged: boolean } | undefined,
  errorCode: string | null,
  uploadedInTab = false
) {
  if (!state) return uploadedInTab
  if (!state.jobId && !state.staged) throw new HttpError(409, errorCode || unconfirmedCloudMessage)
  return true
}

// 直传时只有上传授权，确认原件时才有处理租约。确认失败后允许立即替换，插入新版时会同时作废旧版。
export function canReplace(v: Version, now: number) {
  return (
    (v.status === 'uploading' ||
      v.status === 'failed' ||
      (v.uploaded && (v.status === 'pending' || v.status === 'indexing'))) &&
    (!v.leaseUntil || +v.leaseUntil <= now) &&
    (v.status === 'failed' || v.uploaded || !v.uploadUntil || +v.uploadUntil <= now)
  )
}

export function canResume(v: Version) {
  return (
    v.uploaded &&
    v.indexProfile === indexProfile &&
    v.completedChunks < v.totalChunks &&
    (v.status === 'pending' || v.status === 'indexing' || v.status === 'failed')
  )
}

// 迟到的请求只读进度，不能替浏览器启动下一批。
export function indexBatchSize(v: Version, offset: number, resume = false) {
  if (offset > v.completedChunks) throw new HttpError(409, '分片顺序不一致，请刷新文档列表')
  if (offset < v.completedChunks || v.status === 'ready' || v.status === 'superseded') return 0
  if (!v.uploaded || !v.totalChunks) throw new HttpError(409, '请重新上传原件')
  if (v.indexProfile !== indexProfile) throw new HttpError(409, '索引配置已变更，请重新导入')
  if ((v.status === 'failed' || isPaused(v)) && !resume) return 0
  if (!canResume(v)) throw new HttpError(409, '无法继续处理该版本')
  return Math.min(embeddingBatchSize, v.totalChunks - offset)
}

export function claimBatchSize(v: Version, input: z.infer<typeof processInput>, now: number, lastUsage: string | null) {
  const count = indexBatchSize(v, input.offset, input.resume)
  if (!count) return 0
  if (v.leaseUntil && +v.leaseUntil > now) {
    if (input.resume || input.autoRetry) throw new RateLimitError('当前批次仍在处理中，请稍后重试', +v.leaseUntil - now)
    return 0
  }
  if (!input.resume && lastUsage !== null && lastUsage !== 'released')
    throw new HttpError(409, '本批次已提交或用量待核对，请刷新文档列表')
  return count
}

export function resumeWhileBusy(v: Version, input: z.infer<typeof processInput>): Version | null {
  if (!input.resume || input.offset !== v.completedChunks || !isPaused(v)) return null
  return { ...v, errorCode: null }
}

export function pauseIndexBatch(v: Version, offset: number, now: number): Version | null {
  if (
    !canResume(v) ||
    v.completedChunks !== offset ||
    v.status === 'failed' ||
    isPaused(v) ||
    (v.leaseUntil && +v.leaseUntil > now)
  )
    return null
  return { ...v, status: 'pending', errorCode: importPaused, leaseId: null, leaseUntil: null }
}

export function advanceIndexBatch(current: Version, claimed: Version, count: number, now: number) {
  checkClaim(current, claimed.leaseId, now)
  if (
    current.status !== 'indexing' ||
    current.totalChunks !== claimed.totalChunks ||
    count <= 0 ||
    count !== indexBatchSize(current, claimed.completedChunks)
  )
    throw new HttpError(409, '任务进度已变化')
  const next = { ...current, completedChunks: current.completedChunks + count }
  release(next)
  if (next.completedChunks === next.totalChunks) next.status = 'ready'
  return next
}

// 超时后仍可释放自己的租约，不能覆盖已提交的进度或其他请求新领的批次。
export function interruptIndexBatch(
  current: Version,
  claimed: Version,
  status: 'pending' | 'failed',
  errorCode: string | null
) {
  if (!claimed.leaseId || current.leaseId !== claimed.leaseId || current.completedChunks !== claimed.completedChunks)
    return null
  const next = { ...current, status, errorCode }
  release(next)
  return next
}

export function progress(
  v: Version & { pageCount?: number; cloudBlocked?: boolean },
  now = Date.now()
): VersionProgress {
  const replaceable = canReplace(v, now)
  const interrupted = v.status === 'uploading' && replaceable
  const awaitingJob = v.preparation === 'worker-cloud' && v.status === 'uploading' && v.cloudBlocked
  const pages = v.pageCount
    ? {
        total: v.pageCount,
        cloud: v.pdfSelection?.pages.length ?? (v.preparation === 'worker-cloud' ? v.pageCount : 0)
      }
    : undefined
  return {
    id: v.id,
    version: v.version,
    status: interrupted ? 'failed' : isPaused(v) ? 'paused' : v.status,
    completedChunks: v.completedChunks,
    totalChunks: v.totalChunks,
    canReplace: replaceable && !awaitingJob,
    retryCloud:
      v.preparation === 'worker-cloud' &&
      v.indexProfile === indexProfile &&
      !v.uploaded &&
      !v.leaseId &&
      v.cloudBlocked === false &&
      (v.status === 'uploading' || v.status === 'failed') &&
      +v.createdAt + uploadLifetime > now
        ? { name: v.name, mode: v.pdfSelection ? 'auto' : 'cloud', source: v.cloudSource ?? 'site' }
        : undefined,
    resume: canResume(v) ? { name: v.name, pages } : undefined,
    error: isPaused(v)
      ? null
      : (v.errorCode ?? (interrupted ? (awaitingJob ? unconfirmedCloudMessage : '上传中断，请重新选择原件') : null))
  }
}

export function release(v: Version) {
  v.leaseId = null
  v.leaseUntil = null
}

export function claim(v: Version, now: number) {
  v.leaseId = randomUUID()
  // 读回大文件和解析可能跨过一分钟，向量批次仍用原来的短租约。
  v.leaseUntil = new Date(now + (v.uploaded ? 60_000 : 240_000))
  v.errorCode = null
}

export function checkClaim(v: Version, claimId: string | null, now: number) {
  if (!claimId || v.leaseId !== claimId || !v.leaseUntil || +v.leaseUntil <= now) {
    throw new HttpError(409, '请求已过期，请检查文档状态')
  }
}

export type VersionSource = { baseId: string | null; documentVersionIds?: string[] }

export function versionsMatch(source: VersionSource, owners: ReadonlyMap<string, string>) {
  return (source.documentVersionIds ?? []).every((id) => !!source.baseId && owners.get(id) === source.baseId)
}

// 续聊只使用当前生效的资料。已被替换但仍在保留期内的旧版本只能用于回看和在途回答。
const activeDocuments = `
  JOIN knowledge_document d ON d.id=v."documentId" AND d."userId"=v."userId" AND d."activeVersionId"=v.id
  JOIN knowledge_base b ON b.id=d."baseId" AND b."userId"=d."userId"
  WHERE v."userId"=$1 AND v.status='ready' AND v.uploaded
    AND v."deletedAt" IS NULL AND v."cleanedAt" IS NULL AND d."deletedAt" IS NULL AND b."deletedAt" IS NULL`

export function versionIds(sources: VersionSource[]) {
  return [...new Set(sources.flatMap((source) => source.documentVersionIds ?? []))].sort()
}

export async function activeVersions(q: Query, userId: string, ids: string[]) {
  if (!ids.length) return new Map<string, string>()
  const rows = await q<{ id: string; baseId: string }>(
    `SELECT v.id,d."baseId" FROM document_version v ${activeDocuments} AND v.id=ANY($2::text[])`,
    [userId, ids]
  )
  return new Map(rows.map((row) => [row.id, row.baseId]))
}

export type CitationRef = Pick<KnowledgeCitation, 'documentId' | 'versionId' | 'chunkId'>

// 只批量取标题，按引用所在轮次的库、版本、文档、分片核验，不读取历史正文。
export async function citationTitles(
  q: Query,
  userId: string,
  sources: (VersionSource & { citations?: CitationRef[] })[]
) {
  const titles = new Map<CitationRef, string>()
  const chunks = sources.flatMap((source) => source.citations?.map((ref) => ref.chunkId) ?? [])
  if (!chunks.length) return titles
  const rows = await q<CitationRef & { name: string; baseId: string }>(
    `SELECT v.name,d."baseId",c.id AS "chunkId",d.id AS "documentId",v.id AS "versionId"
    FROM document_chunk c JOIN document_version v ON v.id=c."versionId" ${activeDocuments}
    AND c.id=ANY($2::text[])`,
    [userId, [...new Set(chunks)]]
  )
  const labels = new Map(rows.map((row) => [row.chunkId, row]))
  for (const source of sources) {
    for (const ref of source.citations ?? []) {
      const label = labels.get(ref.chunkId)
      if (
        label &&
        label.baseId === source.baseId &&
        label.documentId === ref.documentId &&
        label.versionId === ref.versionId &&
        source.documentVersionIds?.includes(ref.versionId)
      )
        titles.set(ref, label.name)
    }
  }
  return titles
}
