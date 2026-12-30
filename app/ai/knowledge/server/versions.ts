import 'server-only'
import type { Query } from '@/lib/db'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { HttpError } from '@/lib/http'
import type { CloudSource, PdfSelection } from '@/app/ai/knowledge/import/pdf'
import type { KnowledgeCitation, VersionProgress } from '@/app/ai/knowledge/types'
import { indexProfile } from '@/app/api/knowledge/search/profile'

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

export const preparation = z.enum(['worker', 'worker-cloud'])
export type Version = Pick<VersionProgress, 'id' | 'version' | 'status' | 'totalChunks' | 'completedChunks'> & {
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

export function progress(
  v: Version & { pageCount?: number; cloudBlocked?: boolean },
  now = Date.now()
): VersionProgress {
  const replaceable = canReplace(v, now)
  const interrupted = v.status === 'uploading' && replaceable
  const pages = v.pageCount
    ? {
        total: v.pageCount,
        cloud: v.pdfSelection?.pages.length ?? (v.preparation === 'worker-cloud' ? v.pageCount : 0)
      }
    : undefined
  return {
    id: v.id,
    version: v.version,
    status: interrupted ? 'failed' : v.status,
    completedChunks: v.completedChunks,
    totalChunks: v.totalChunks,
    canReplace: replaceable,
    retryCloud:
      v.preparation === 'worker-cloud' &&
      v.indexProfile === indexProfile &&
      !v.uploaded &&
      !v.leaseId &&
      v.cloudBlocked === false &&
      (v.status === 'uploading' || v.status === 'failed') &&
      +v.createdAt + 86_400_000 > now
        ? { name: v.name, mode: v.pdfSelection ? 'auto' : 'cloud', source: v.cloudSource ?? 'site' }
        : undefined,
    resume: canResume(v) ? { name: v.name, pages } : undefined,
    error: v.errorCode ?? (interrupted ? '上传中断，请重新上传原件' : null)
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
    throw new HttpError(409, '请求已过期，请重新导入')
  }
}

// 续聊只使用当前生效的资料。已被替换但仍在保留期内的旧版本只能用于回看和在途回答。
const activeDocuments = `
  JOIN knowledge_document d ON d.id=v."documentId" AND d."userId"=v."userId" AND d."activeVersionId"=v.id
  JOIN knowledge_base b ON b.id=d."baseId" AND b."userId"=d."userId"
  WHERE v."userId"=$1 AND b.id=ANY($2::text[]) AND v.status='ready' AND v.uploaded
    AND v."deletedAt" IS NULL AND v."cleanedAt" IS NULL AND d."deletedAt" IS NULL AND b."deletedAt" IS NULL`

export async function activeVersions(q: Query, userId: string, baseIds: string[], ids: string[]) {
  if (!ids.length) return []
  const rows = await q<{ id: string }>(
    `SELECT v.id FROM document_version v ${activeDocuments} AND v.id=ANY($3::text[])`,
    [userId, baseIds, ids]
  )
  return rows.map((row) => row.id)
}

export type CitationRef = Pick<KnowledgeCitation, 'documentId' | 'versionId' | 'chunkId'>

// 历史记录只存引用标识。逐项核对分片、版本和文档，忽略未引用的候选和回放时补齐的标签。
export async function citationTitles(q: Query, userId: string, baseIds: string[], refs: CitationRef[]) {
  const titles = new Map<CitationRef, string>()
  if (!refs.length) return titles
  const rows = await q<CitationRef & { name: string }>(
    `SELECT v.name,c.id AS "chunkId",d.id AS "documentId",v.id AS "versionId"
    FROM document_chunk c JOIN document_version v ON v.id=c."versionId" ${activeDocuments}
    AND c.id=ANY($3::text[])`,
    [userId, baseIds, [...new Set(refs.map((ref) => ref.chunkId))]]
  )
  const labels = new Map(rows.map((row) => [row.chunkId, row]))
  for (const ref of refs) {
    const label = labels.get(ref.chunkId)
    if (label && label.documentId === ref.documentId && label.versionId === ref.versionId) titles.set(ref, label.name)
  }
  return titles
}
