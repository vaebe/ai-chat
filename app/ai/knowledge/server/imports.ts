import 'server-only'
import { randomUUID, hash } from 'node:crypto'
import { z } from 'zod'
import { HttpError, missing } from '@/lib/http'
import type { ImportResult, UploadTicket } from '../types.ts'
import { decodeText, sourceText } from '../import/split.ts'
import { previewPageSize, planBytes, fileBytes } from '../import/limits.ts'
import { pluginFor, validateUpload } from '../import/formats.ts'
import { validatePlan } from './validate-plan.ts'
import { dimensions, indexProfile } from '../search/profile.ts'
import {
  id,
  metadata,
  preparation,
  progress,
  temporaryKey,
  documentPrefix,
  canReplace,
  release,
  claim,
  checkClaim,
  type Version
} from './versions.ts'
import { maxPages, type CloudPdfParser } from '../import/pdf.ts'
import { documentStore, type ImportStore, type ImportTx } from './documents.ts'
import { embedDocuments } from '../search/embedding.ts'
import { cloudPdf, processCloudPdf } from './cloud.ts'
import { documentStorage } from './storage.ts'

const planFile = z.object({
  size: z.number().int().positive().max(planBytes),
  digest: z.string().regex(/^[a-f0-9]{64}$/)
})
const ticket = metadata
  .extend({
    preparation,
    size: z.number().int().positive(),
    digest: z.string().regex(/^[a-f0-9]{64}$/)
  })
  .strict()
type RequestInfo = z.infer<typeof ticket>

export type FileStore = {
  copy: (from: string, to: string) => Promise<void>
  get: (key: string, size: number) => Promise<Uint8Array>
  sign: (
    key: string,
    size: number,
    contentType: string,
    digest: string,
    expiresIn: number
  ) => Promise<Required<Pick<UploadTicket, 'url' | 'headers' | 'method' | 'expiresAt'>>>
}
type Dependencies = {
  store: ImportStore
  files: FileStore
  embed: (userId: string, texts: string[], batchId: string) => Promise<number[][]>
  cloud?: CloudPdfParser
  clock?: () => number
}

const batchSize = 16
const day = 24 * 60 * 60_000
function result(v: Version, unchanged: boolean): ImportResult {
  return {
    documentId: v.documentId,
    versionId: v.id,
    status: v.status,
    unchanged,
    totalChunks: v.totalChunks
  }
}

function mime(name: string) {
  return pluginFor(name).mime
}

function planKey(v: Version, digest: string) {
  return documentPrefix(v.documentId, v.id) + 'plan-' + digest
}

function checkFile(v: Version, bytes: Uint8Array) {
  if (v.size !== bytes.length || v.digest !== hash('sha256', bytes))
    throw new HttpError(400, '文件大小或内容校验失败，请重新上传')
  if (pluginFor(v.name).output === 'text') return
  const signature = Buffer.from(bytes.subarray(0, 5)).toString('hex')
  if (signature.startsWith('d0cf11e0')) throw new HttpError(400, '不支持加密或旧版 Office 文档')
  if (!signature.startsWith(pluginFor(v.name).signature ?? '')) {
    throw new HttpError(400, '文件内容与扩展名不符')
  }
}

export function createImports({ store, files, embed, cloud, clock = Date.now }: Dependencies) {
  async function reserve(tx: ImportTx, userId: string, info: RequestInfo) {
    const { baseId, documentId, name, size, digest, requestId } = info
    const identity = [baseId, documentId, name, size, digest, indexProfile, info.preparation]
    const fingerprint = hash('sha256', JSON.stringify(identity))
    const replay = await tx.lookup(requestId)
    if (replay) {
      if (replay.fingerprint !== fingerprint) throw new HttpError(409, '请求编号已被用于其他内容或目标')
      return { v: await tx.version(replay.versionId), unchanged: true }
    }
    const doc = await tx.document(info)
    const pending = doc.pendingVersionId ? await tx.version(doc.pendingVersionId) : null
    const active = doc.activeVersionId ? await tx.version(doc.activeVersionId) : null
    for (const v of [pending, active]) {
      if (
        v &&
        !(v === pending && v.uploaded && canReplace(v, clock())) &&
        v.preparation === info.preparation &&
        v.status !== 'failed' &&
        v.digest === digest &&
        v.indexProfile === indexProfile &&
        mime(v.name) === mime(name) &&
        v.size === size &&
        (v.uploaded || v.name === name)
      ) {
        // 重新选回正式版时先撤下可替换的旧任务，避免其下一批处理完后覆盖正式版。
        if (pending && v === active) await tx.discardPending(doc.id, pending.id)
        await tx.remember(requestId, { fingerprint, versionId: v.id })
        return { v, unchanged: true }
      }
      // 新请求即使与当前正式版相同，也不能在另一个更新仍有效时误报替换成功。
      if (pending && v === pending && !canReplace(pending, clock())) throw new HttpError(409, '当前文档仍在处理中')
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
      objectKey: documentPrefix(doc.id, versionId) + 'original',
      preparation: info.preparation,
      uploadUntil: null,
      uploaded: false,
      status: 'uploading',
      totalChunks: 0,
      completedChunks: 0,
      leaseId: null,
      leaseUntil: null,
      errorCode: null,
      createdAt: new Date(clock())
    }
    await tx.insert(v, doc.pendingVersionId)
    await tx.remember(requestId, { fingerprint, versionId })
    return { v, unchanged: false }
  }

  async function authorize(userId: string, input: unknown): Promise<UploadTicket> {
    const info = ticket.parse(input)
    const { maxBytes } = validateUpload(info.name, info.size)
    if (info.preparation === 'worker-cloud' && (!cloud || !pluginFor(info.name).cloud))
      throw new HttpError(400, '云端解析未启用或格式不支持')
    const { v, unchanged } = await store.atomic(userId, (tx) => reserve(tx, userId, info))
    if (v.uploaded || (v.leaseUntil && +v.leaseUntil > clock())) return result(v, true)
    const ttl = v.size > fileBytes || v.preparation === 'worker-cloud' ? 1800 : 300
    if (+v.createdAt + day <= clock() + ttl * 1000) throw new HttpError(409, '上传已过期，请重新导入')
    const signed = await files.sign(temporaryKey(v.id), v.size, mime(v.name), v.digest, ttl)
    return store.atomic(userId, async (tx) => {
      const current = await tx.version(v.id)
      if (current.uploaded || (current.leaseUntil && +current.leaseUntil > clock())) return result(current, true)
      current.status = 'uploading'
      current.uploadUntil = new Date(clock() + ttl * 1000)
      current.errorCode = null
      await tx.save(current)
      return { ...result(current, unchanged), maxBytes, ...signed }
    })
  }

  function pendingUpload(v: Version) {
    if (v.uploaded || v.status !== 'uploading' || !v.uploadUntil || +v.uploadUntil <= clock() || v.leaseId)
      throw new HttpError(409, '上传已结束或过期，请重新导入')
    return v
  }

  async function signPlan(userId: string, versionId: string, input: unknown) {
    const file = planFile.parse(input)
    const v = await store.atomic(userId, async (tx) => pendingUpload(await tx.version(id.parse(versionId))))
    return files.sign(planKey(v, file.digest), file.size, 'application/json', file.digest, 300)
  }

  // 外部任务号由服务端保管。浏览器只能操作自己尚未确认的版本。
  async function recognize(userId: string, versionId: string) {
    const v = await store.atomic(userId, async (tx) => pendingUpload(await tx.version(id.parse(versionId))))
    if (!cloud || v.preparation !== 'worker-cloud') throw new HttpError(400, '当前文档未选择云端识别')
    let result
    try {
      result = await processCloudPdf(
        cloud,
        store,
        v,
        async () => {
          const bytes = await files.get(temporaryKey(v.id), v.size)
          checkFile(v, bytes)
          return bytes
        },
        pendingUpload,
        clock
      )
    } catch (error) {
      // 不自动重发收费识别请求。明确失败后允许用户重新选择原件和解析方式。
      if (error instanceof HttpError && error.status !== 409 && error.status !== 404) {
        await store.atomic(userId, async (tx) => {
          const current = await tx.version(v.id)
          if (current.uploaded || current.leaseId || current.status !== 'uploading') return
          current.status = 'failed'
          current.uploadUntil = null
          current.errorCode = error.message
          await tx.save(current)
        })
      }
      throw error
    }
    await store.atomic(userId, async (tx) => {
      pendingUpload(await tx.version(v.id))
      if (result.status === 'pending') await tx.pdf.pending(v.id, result.jobId)
      else await tx.pdf.save(v.id, result.pages, sourceText(result.pages))
    })
    return result.status === 'pending' ? { status: 'pending' as const } : result
  }

  async function complete(userId: string, versionId: string, payload: unknown) {
    const reserved = await store.atomic(userId, async (tx) => {
      const v = await tx.version(id.parse(versionId))
      if (v.uploaded) return { v, claimed: false }
      if (+v.createdAt + day <= clock()) return missing()
      if (!v.uploadUntil || +v.uploadUntil <= clock()) throw new HttpError(409, '上传授权已过期，请重新申请上传')
      if (v.leaseUntil && +v.leaseUntil > clock()) return { v, claimed: false }
      claim(v, clock())
      v.status = 'uploading'
      await tx.save(v)
      return { v, claimed: true }
    })
    const { v } = reserved
    if (!reserved.claimed) return result(v, true)
    try {
      // 每次确认都复制到独立路径。先固定这一份字节再校验，迟到的复制不能覆盖已确认的版本。
      const objectKey = documentPrefix(v.documentId, v.id) + v.leaseId
      await files.copy(temporaryKey(v.id), objectKey)
      const bytes = await files.get(objectKey, v.size)
      checkFile(v, bytes)

      let plan = payload
      if (payload && typeof payload === 'object' && 'planFile' in payload) {
        const file = planFile.parse(payload.planFile)
        const raw = await files.get(planKey(v, file.digest), file.size)
        if (raw.length !== file.size || hash('sha256', raw) !== file.digest)
          throw new HttpError(400, '分片文件校验失败')
        plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
      }
      const { chunks, pages } = validatePlan(v.name, v.digest, bytes, plan, v.preparation === 'worker-cloud')
      return await store.atomic(userId, async (tx) => {
        const current = await tx.version(v.id)
        checkClaim(current, v.leaseId, clock())
        if (pages && v.preparation === 'worker-cloud') {
          const stored = await tx.pdf.text(v.id)
          if (stored.pages !== pages.length || stored.text !== sourceText(pages))
            throw new HttpError(400, '云端解析结果与分片不匹配')
        } else if (pages) await tx.pdf.save(v.id, pages, sourceText(pages))
        await tx.persistChunks(current, chunks)
        current.totalChunks = chunks.length
        // 只有通过校验且仍持有租约的副本才会被索引和预览。保留授权时间供清理任务使用。
        current.objectKey = objectKey
        current.uploaded = true
        current.status = 'pending'
        release(current)
        await tx.save(current)
        return result(current, false)
      })
    } catch (error) {
      const cause =
        error instanceof HttpError
          ? error
          : error instanceof z.ZodError || error instanceof SyntaxError
            ? new HttpError(400, '分片信息无效，请重新导入')
            : new HttpError(503, '原件保存失败，请重新上传')
      await store.atomic(userId, async (tx) => {
        const current = await tx.version(v.id)
        checkClaim(current, v.leaseId, clock())
        release(current)
        current.status = 'failed'
        current.errorCode = cause.message
        await tx.save(current)
      })
      throw cause
    }
  }

  async function preview(
    userId: string,
    versionId: string,
    page?: number
  ): Promise<{ name: string; text: string; pages?: number; startOffset?: number }> {
    if (page !== undefined) z.number().int().min(1).max(maxPages).parse(page)
    const initial = await store.atomic(userId, async (tx) => {
      const v = await tx.version(id.parse(versionId))
      if (!v.uploaded || v.status !== 'ready') return missing()
      if (v.preparation === 'worker-cloud' || pluginFor(v.name).output === 'pages')
        return { cached: true as const, name: v.name, ...(await tx.pdf.text(v.id, page)) }
      return { cached: false as const, v }
    })
    if (initial.cached) return { name: initial.name, text: initial.text, pages: initial.pages }
    const { v } = initial
    const bytes = await files.get(v.objectKey, v.size)
    if (bytes.length !== v.size || hash('sha256', bytes) !== v.digest) throw new HttpError(409, '文档原件校验失败')
    const plugin = pluginFor(v.name)
    const content =
      plugin.output === 'text'
        ? decodeText(bytes)
        : await plugin.read(new File([new Uint8Array(bytes)], v.name), 'browser')
    if (content === null) throw new HttpError(409, '原文不可用，请重新导入')
    const text = typeof content === 'string' ? content : sourceText(content)
    const current = await store.atomic(userId, (tx) => tx.version(v.id))
    if (current.status !== 'ready') return missing()
    if (page !== undefined && text.length > previewPageSize) {
      // 按 UTF-16 偏移分页，边界避开代理对，拼回去仍是原文。
      const boundary = (index: number) => {
        const pos = index * previewPageSize
        return /[\uDC00-\uDFFF]/.test(text.charAt(pos)) ? pos - 1 : pos
      }
      const pages = Math.ceil(text.length / previewPageSize)
      if (page > pages) throw new HttpError(400, '预览页码超出范围')
      const startOffset = boundary(page - 1)
      return { name: v.name, text: text.slice(startOffset, boundary(page)), pages, startOffset }
    }
    return { name: v.name, text }
  }

  // 每次请求只领取一批。文件和模型调用全部留在事务外。
  async function processVersion(userId: string, versionId: string, offset: number) {
    const task = await store.atomic(userId, async (tx) => {
      const v = await tx.version(id.parse(versionId))
      if (v.status === 'ready' || v.status === 'superseded') return { v }
      if (!v.uploaded || !v.totalChunks) throw new HttpError(409, '请重新上传原件')
      if (v.indexProfile !== indexProfile) throw new HttpError(409, '索引配置已变更，请重新导入')
      if (v.status === 'failed') return { v }
      if (offset !== v.completedChunks) {
        if (offset < v.completedChunks) return { v }
        throw new HttpError(409, '分片顺序不一致，请重新导入')
      }
      const now = clock()
      if (v.leaseUntil && +v.leaseUntil > now) return { v }
      if ((await tx.running(new Date(now))) >= 2) throw new HttpError(429, '同时最多处理两份文档，请稍后重试')
      claim(v, now)
      v.status = 'indexing'
      await tx.save(v)
      const texts = await tx.batch(v, batchSize)
      return { v, texts }
    })
    const { v, texts } = task
    if (!texts) return progress(v)
    const commit = (fn: (tx: ImportTx, current: Version) => Promise<void>) =>
      store.atomic(userId, async (tx) => {
        const current = await tx.version(v.id)
        checkClaim(current, v.leaseId, clock())
        release(current)
        await fn(tx, current)
        await tx.save(current)
        return progress(current)
      })
    try {
      const expected = Math.min(batchSize, v.totalChunks - v.completedChunks)
      if (!expected || texts.length !== expected) throw new HttpError(409, '文档片段不完整，请重新导入')
      // 单次请求独立记账，重复提交按已写入的偏移量去重。
      const usageId = `${v.id}:${Math.floor(v.completedChunks / batchSize)}:${v.leaseId}`
      const vectors = await embed(userId, texts, usageId)
      if (
        vectors.length !== expected ||
        vectors.some(
          (vector) => vector.length !== dimensions || !vector.every(Number.isFinite) || !vector.some(Boolean)
        )
      )
        throw new Error('invalid embeddings')
      return await commit(async (tx, current) => {
        await tx.persistBatch(current, vectors)
        current.completedChunks += vectors.length
        if (current.completedChunks === current.totalChunks) current.status = 'ready'
      })
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) throw error
      return commit(async (_, current) => {
        const cause = error as { statusCode?: number } | undefined
        const limited = cause?.statusCode === 429 || (error instanceof HttpError && error.status === 429)
        current.status = 'failed'
        current.errorCode =
          error instanceof HttpError ? error.message : limited ? '向量服务限流，请稍后重试' : '处理失败，请稍后重试'
      })
    }
  }

  return {
    signPlan,
    recognize,
    status: (userId: string, versionId: string) =>
      store.atomic(userId, async (tx) => progress(await tx.version(id.parse(versionId)), clock())),
    complete,
    preview,
    processVersion,
    authorize
  }
}

export const imports = createImports({
  cloud: cloudPdf(),
  store: documentStore,
  files: documentStorage,
  embed: embedDocuments
})
