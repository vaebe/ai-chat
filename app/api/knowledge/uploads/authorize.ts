import 'server-only'
import { randomUUID, hash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { HttpError, missing } from '@/lib/http'
import type { UploadTicket } from '@/app/ai/knowledge/types'
import { fileBytes } from '@/app/ai/knowledge/import/limits'
import { pdfCloudDisabled, pluginFor, validateUpload } from '@/app/ai/knowledge/import/formats'
import { maxPages } from '@/app/ai/knowledge/import/pdf'
import { indexProfile } from '@/app/api/knowledge/search/profile'
import {
  id,
  metadata,
  preparation,
  canReplace,
  canResume,
  importResult,
  unconfirmedCloudMessage,
  uploadLifetime,
  type Version
} from '@/app/api/knowledge/versions'
import { withImportTransaction, type ImportTx } from '@/app/api/knowledge/documents'
import { originalKey, temporaryKey } from '@/app/api/knowledge/storage'
import { getKnowledgeDocuments, signUpload } from '@/lib/object-storage'
import { cloudCredentials, type CloudCredentials } from './cloud'

const ticket = metadata
  .extend({
    preparation,
    retryVersionId: id.optional(),
    cloudSource: z.enum(['site', 'personal']).nullable().optional(),
    pdfSelection: z
      .strictObject({
        pageCount: z.number().int().min(2).max(maxPages),
        pages: z
          .array(z.number().int().positive())
          .min(1)
          .max(maxPages - 1)
      })
      .refine(
        ({ pages, pageCount }) =>
          pages.length < pageCount && pages.every((p, i) => p <= pageCount && (!i || p > pages[i - 1]))
      )
      .optional(),
    size: z.number().int().positive(),
    digest: z.string().regex(/^[a-f0-9]{64}$/)
  })
  .strict()
type RequestInfo = z.infer<typeof ticket>

async function reserve(tx: ImportTx, userId: string, info: RequestInfo, credentials?: CloudCredentials | HttpError) {
  const { baseId, documentId, name, size, digest, requestId } = info
  const identity: unknown[] = [baseId, documentId, name, size, digest, indexProfile, info.preparation]
  if (info.pdfSelection) identity.push(info.pdfSelection)
  const fingerprint = hash('sha256', JSON.stringify(identity))
  const replay = await tx.lookup(requestId)
  if (replay) {
    if (replay.fingerprint !== fingerprint) throw new HttpError(409, '请求编号已被用于其他内容或目标')
    return { v: await tx.version(replay.versionId), unchanged: true }
  }
  const doc = await tx.document(info)
  const pending = doc.pendingVersionId ? await tx.version(doc.pendingVersionId) : null
  const active = doc.activeVersionId ? await tx.version(doc.activeVersionId) : null
  const replaceable = pending && canReplace(pending, Date.now())
  for (const v of [pending, active]) {
    if (
      v &&
      (v.status !== 'failed' || canResume(v) || (replaceable && !v.uploaded && v.preparation === 'worker-cloud')) &&
      v.preparation === info.preparation &&
      isDeepStrictEqual(v.pdfSelection, info.pdfSelection ?? null) &&
      v.digest === digest &&
      v.indexProfile === indexProfile &&
      pluginFor(v.name).mime === pluginFor(name).mime &&
      v.size === size &&
      (v.uploaded || v.name === name)
    ) {
      // 授权过期且从未提交云端，用户重新上传时按新配置创建版本。已提交的任务仍绑定原凭据。
      if (v === pending && replaceable && !v.uploaded && v.preparation === 'worker-cloud') {
        const state = await tx.pdf.state(v.id)
        if (!state || (v.status === 'failed' && !state.jobId && !state.staged)) continue
      }
      // 重新选回正式版时先撤下可替换的旧任务，避免其下一批处理完后覆盖正式版。
      if (pending && v === active) await tx.discardPending(doc.id, pending.id)
      await tx.remember(requestId, { fingerprint, versionId: v.id })
      return { v, unchanged: true }
    }
    // 新请求即使与当前正式版相同，也不能在另一个更新仍有效时误报替换成功。
    if (pending && v === pending && !replaceable) throw new HttpError(409, '当前文档仍在处理中')
  }
  // 续索引或复用正式版本不再调用云端，只有新识别才需要可用凭据。
  if (credentials instanceof HttpError) throw credentials
  if (info.preparation === 'worker-cloud') {
    const plugin = pluginFor(name)
    if (!credentials && plugin.supportsPdfSelection) throw new HttpError(pdfCloudDisabled, '云端解析未启用')
    if (!credentials || !plugin.cloud) throw new HttpError(400, '云端解析未启用或格式不支持')
    if (info.cloudSource !== credentials.source) throw new HttpError(409, '云端解析来源已变更，请刷新页面后重新确认')
  }
  const versionId = randomUUID()
  const v: Version = {
    id: versionId,
    userId,
    documentId: doc.id,
    version: doc.nextVersion,
    name,
    requestId,
    digest,
    size,
    indexProfile,
    objectKey: originalKey(doc.id, versionId),
    preparation: info.preparation,
    cloudSource: credentials?.source ?? null,
    cloudKeyHash: credentials?.keyHash ?? null,
    pdfSelection: info.pdfSelection ?? null,
    uploadUntil: null,
    uploaded: false,
    status: 'uploading',
    totalChunks: 0,
    completedChunks: 0,
    leaseId: null,
    leaseUntil: null,
    errorCode: null,
    createdAt: new Date()
  }
  await tx.insert(v, doc.pendingVersionId)
  await tx.remember(requestId, { fingerprint, versionId })
  return { v, unchanged: false }
}

async function cloudTask(tx: ImportTx, v: Version) {
  const state = await tx.pdf.state(v.id)
  if (state && !state.jobId && !state.staged) throw new HttpError(409, v.errorCode || unconfirmedCloudMessage)
  return state
}

// 有任务号或暂存结果时只续期，不再签发原件的上传地址。
async function renewCloud(tx: ImportTx, v: Version): Promise<UploadTicket> {
  const now = Date.now()
  if (+v.createdAt + uploadLifetime <= now) throw new HttpError(409, '上传已过期，请重新导入')
  v.status = 'uploading'
  v.uploadUntil = new Date(Math.min(now + 30 * 60_000, +v.createdAt + uploadLifetime))
  v.errorCode = null
  await tx.saveProgress(v)
  return { ...importResult(v, true), reuseUpload: true }
}

// 只续期当前版本，不创建新文档、不重新签发原件地址，也不跟随用户切换额度。
async function retryCloud(userId: string, versionId: string, info: RequestInfo): Promise<UploadTicket> {
  return withImportTransaction(userId, async (tx) => {
    const v = await tx.version(versionId)
    if (v.documentId !== info.documentId) return missing()
    const doc = await tx.document(info)
    if (
      doc.pendingVersionId !== v.id ||
      v.indexProfile !== indexProfile ||
      v.uploaded ||
      v.leaseId ||
      !['uploading', 'failed'].includes(v.status)
    )
      throw new HttpError(409, '导入状态已变化，请刷新文档列表')
    if (
      v.preparation !== 'worker-cloud' ||
      info.preparation !== v.preparation ||
      v.name !== info.name ||
      v.digest !== info.digest ||
      v.size !== info.size ||
      !isDeepStrictEqual(v.pdfSelection, info.pdfSelection ?? null)
    )
      throw new HttpError(409, '请使用原文件和原解析方式重试')
    if ((v.cloudSource ?? 'site') !== info.cloudSource) throw new HttpError(409, '请使用原来的云端解析来源重试')

    await cloudTask(tx, v)
    return renewCloud(tx, v)
  })
}

export async function authorizeUpload(userId: string, input: unknown): Promise<UploadTicket> {
  const info = ticket.parse(input)
  const { maxBytes } = validateUpload(info.name, info.size)
  const plugin = pluginFor(info.name)
  if (info.pdfSelection && (info.preparation !== 'worker-cloud' || !plugin.supportsPdfSelection))
    throw new HttpError(400, '仅云端识别 PDF 时可指定页码')
  if (info.retryVersionId) return retryCloud(userId, info.retryVersionId, info)
  // 在导入事务外读取配置，避免占用事务连接等待另一条连接。复用已有版本时忽略凭据错误。
  let credentials: CloudCredentials | HttpError | undefined
  if (info.preparation === 'worker-cloud') {
    credentials = await cloudCredentials(userId).catch((error: unknown) => {
      if (error instanceof HttpError) return error
      throw error
    })
  }
  const upload = await withImportTransaction(userId, async (tx) => {
    const { v, unchanged } = await reserve(tx, userId, info, credentials)
    if (info.preparation === 'worker-cloud' && !v.uploaded && (v.cloudSource ?? 'site') !== info.cloudSource)
      throw new HttpError(409, '此文件已有其他来源的云端任务，请检查原任务')
    if (v.uploaded || (v.leaseUntil && +v.leaseUntil > Date.now())) return { ticket: importResult(v, true) }
    if (unchanged && v.preparation === 'worker-cloud' && (await cloudTask(tx, v)))
      return { ticket: await renewCloud(tx, v) }
    return { v, unchanged }
  })
  if (upload.ticket) return upload.ticket
  const { v, unchanged } = upload
  const ttl = v.size > fileBytes || v.preparation === 'worker-cloud' ? 1800 : 300
  if (+v.createdAt + uploadLifetime <= Date.now() + ttl * 1000) throw new HttpError(409, '上传已过期，请重新导入')
  const signed = await signUpload(getKnowledgeDocuments(), {
    key: temporaryKey(v.id),
    size: v.size,
    contentType: pluginFor(v.name).mime,
    digest: v.digest,
    expiresIn: ttl
  })
  return withImportTransaction(userId, async (tx) => {
    const current = await tx.version(v.id)
    if (current.uploaded || (current.leaseUntil && +current.leaseUntil > Date.now())) return importResult(current, true)
    if (current.preparation === 'worker-cloud' && (await cloudTask(tx, current))) return renewCloud(tx, current)
    current.status = 'uploading'
    current.uploadUntil = new Date(Date.now() + ttl * 1000)
    current.errorCode = null
    await tx.saveProgress(current)
    return { ...importResult(current, unchanged), maxBytes, ...signed }
  })
}
