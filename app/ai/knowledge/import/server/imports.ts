import 'server-only'
import { randomUUID, hash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { retryDatabase } from '@/lib/db'
import { HttpError, missing } from '@/lib/http'
import type { ImportResult, UploadTicket } from '@/app/ai/knowledge/types'
import { sourceText } from '@/app/ai/knowledge/import/split'
import { planBytes, fileBytes, PlanError } from '@/app/ai/knowledge/import/limits'
import { pdfCloudDisabled, pluginFor, validateUpload } from '@/app/ai/knowledge/import/formats'
import { validatePlan } from './validate-plan.ts'
import { dimensions, indexProfile } from '@/app/ai/knowledge/search/profile'
import {
  id,
  metadata,
  preparation,
  progress,
  canReplace,
  canResume,
  release,
  claim,
  checkClaim,
  type Version
} from '@/app/ai/knowledge/server/versions'
import { maxPages, type CloudPdfParser } from '@/app/ai/knowledge/import/pdf'
import { documentStore, type ImportStore, type ImportTx } from '@/app/ai/knowledge/server/documents'
import { embedDocuments } from '@/app/ai/knowledge/search/embedding'
import { cloudPdf, processCloudPdf, recognitionFailure, UnconfirmedSubmission } from './cloud.ts'
import { documentStorage, originalKey, temporaryKey, planKey, type FileStore } from '@/app/ai/knowledge/server/storage'

const planFile = z.object({
  size: z.number().int().positive().max(planBytes),
  digest: z.string().regex(/^[a-f0-9]{64}$/)
})
const failedPlan = z.strictObject({
  digest: z.string(),
  planFailure: z.enum(['empty', 'characters', 'chunks', 'size'])
})
const ticket = metadata
  .extend({
    preparation,
    retryVersionId: id.optional(),
    // 旧版页面只支持站点。新版页面在未启用云端时明确传 null。
    cloudSource: z.enum(['site', 'personal']).nullable().default('site'),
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

type Dependencies = {
  store: ImportStore
  files: FileStore
  embed: (userId: string, texts: string[], batchId: string) => Promise<number[][]>
  cloud: typeof cloudPdf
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
    totalChunks: v.totalChunks,
    completedChunks: v.completedChunks
  }
}

function mime(name: string) {
  return pluginFor(name).mime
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
  async function reserve(tx: ImportTx, userId: string, info: RequestInfo, parser?: CloudPdfParser | HttpError) {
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
    const replaceable = pending && canReplace(pending, clock())
    for (const v of [pending, active]) {
      if (
        v &&
        (v.status !== 'failed' || canResume(v) || (replaceable && !v.uploaded && v.preparation === 'worker-cloud')) &&
        v.preparation === info.preparation &&
        isDeepStrictEqual(v.pdfSelection, info.pdfSelection ?? null) &&
        v.digest === digest &&
        v.indexProfile === indexProfile &&
        mime(v.name) === mime(name) &&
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
    if (parser instanceof HttpError) throw parser
    if (info.preparation === 'worker-cloud') {
      const plugin = pluginFor(name)
      if (!parser && plugin.supportsPdfSelection) throw new HttpError(pdfCloudDisabled, '云端解析未启用')
      if (!parser || !plugin.cloud) throw new HttpError(400, '云端解析未启用或格式不支持')
      if (info.cloudSource !== parser.source) throw new HttpError(409, '云端解析来源已变更，请刷新页面后重新确认')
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
      cloudSource: parser?.source ?? null,
      cloudKeyHash: parser?.keyHash ?? null,
      pdfSelection: info.pdfSelection ?? null,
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

  async function checkCloudRetry(tx: ImportTx, v: Version) {
    if (v.preparation !== 'worker-cloud' || v.status !== 'failed' || v.uploaded) return
    const state = await tx.pdf.state(v.id)
    // 已提交、没有可继续的任务或结果。原请求不能重启失败版本或再次付费。
    if (state && !state.jobId && !state.staged) throw new HttpError(409, v.errorCode || '识别已结束，请重新导入')
  }

  // 只续期当前版本，不创建新文档、不重新签发原件地址，也不跟随用户切换额度。
  async function retryCloud(userId: string, versionId: string, info: RequestInfo): Promise<UploadTicket> {
    return store.atomic(userId, async (tx) => {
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
      const state = await tx.pdf.state(v.id)
      if (state && !state.jobId && !state.staged)
        throw new HttpError(409, v.errorCode || '云端提交结果尚未确认，请先核对，避免重复扣费')
      const now = clock()
      if (+v.createdAt + day <= now) throw new HttpError(409, '上传已过期，请重新导入')
      v.status = 'uploading'
      v.uploadUntil = new Date(Math.min(now + 30 * 60_000, +v.createdAt + day))
      v.errorCode = null
      await tx.save(v)
      return { ...result(v, true), reuseUpload: true }
    })
  }

  async function authorize(userId: string, input: unknown): Promise<UploadTicket> {
    const info = ticket.parse(input)
    const { maxBytes } = validateUpload(info.name, info.size)
    const plugin = pluginFor(info.name)
    if (info.pdfSelection && (info.preparation !== 'worker-cloud' || !plugin.supportsPdfSelection))
      throw new HttpError(400, '仅云端识别 PDF 时可指定页码')
    if (info.retryVersionId) return retryCloud(userId, info.retryVersionId, info)
    // 在导入事务外读取配置，避免占用事务连接等待另一条连接。复用已有版本时忽略凭据错误。
    let parser: CloudPdfParser | HttpError | undefined
    if (info.preparation === 'worker-cloud') {
      parser = await cloud(userId).catch((error: unknown) => {
        if (error instanceof HttpError) return error
        throw error
      })
    }
    const { v, unchanged } = await store.atomic(userId, async (tx) => {
      const reservation = await reserve(tx, userId, info, parser)
      if (
        info.preparation === 'worker-cloud' &&
        !reservation.v.uploaded &&
        (reservation.v.cloudSource ?? 'site') !== info.cloudSource
      )
        throw new HttpError(409, '此文件已有其他来源的云端任务，请检查原任务')
      await checkCloudRetry(tx, reservation.v)
      return reservation
    })
    if (v.uploaded || (v.leaseUntil && +v.leaseUntil > clock())) return result(v, true)
    const ttl = v.size > fileBytes || v.preparation === 'worker-cloud' ? 1800 : 300
    if (+v.createdAt + day <= clock() + ttl * 1000) throw new HttpError(409, '上传已过期，请重新导入')
    const signed = await files.sign({
      key: temporaryKey(v.id),
      size: v.size,
      contentType: mime(v.name),
      digest: v.digest,
      expiresIn: ttl
    })
    return store.atomic(userId, async (tx) => {
      const current = await tx.version(v.id)
      if (current.uploaded || (current.leaseUntil && +current.leaseUntil > clock())) return result(current, true)
      await checkCloudRetry(tx, current)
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
    return files.sign({
      key: planKey(v, file.digest),
      size: file.size,
      contentType: 'application/json',
      digest: file.digest,
      expiresIn: 300
    })
  }

  // 外部任务号由服务端保管。浏览器只能操作自己尚未确认的版本。
  async function recognize(userId: string, versionId: string) {
    const v = await store.atomic(userId, async (tx) => pendingUpload(await tx.version(id.parse(versionId))))
    if (v.preparation !== 'worker-cloud') throw new HttpError(400, '当前文档未选择云端识别')
    const result = await processCloudPdf(
      cloud,
      store,
      v,
      async () => {
        const bytes = await files.get(temporaryKey(v.id), v.size).catch((error: unknown) => {
          throw recognitionFailure(v.id, '原件读取服务', error)
        })
        checkFile(v, bytes)
        return bytes
      },
      pendingUpload,
      clock
    ).catch((error: unknown) => ({ status: 'error' as const, error }))
    const saved = await store.atomic(userId, async (tx) => {
      const current = pendingUpload(await tx.version(v.id))
      // 首个成功结果一经暂存就固定下来。并发轮询或响应丢失后的重放都读取同一份。
      const stored = await tx.pdf.recognized(v.id)
      const source = v.cloudSource ?? 'site'
      if (stored)
        return {
          status: 'ready' as const,
          pages: stored.recognized.map((text, i) => ({ page: i + 1, text })),
          usage: { source, credits: stored.credits }
        }
      if (result.status === 'submitted')
        throw new UnconfirmedSubmission(409, '云端提交结果尚未确认，请先核对，避免重复扣费')
      if (result.status === 'error') {
        const error = recognitionFailure(v.id, '云端识别', result.error)
        if (error.status !== 409 && error.status !== 404) {
          current.status = 'failed'
          current.uploadUntil = null
          current.errorCode = error.message
          // 轮询暂时失败时保留任务号，手动重试仅查询这笔任务。
          if (error.status !== 429 && error.status < 500) await tx.pdf.clearRecognition(v.id)
          await tx.save(current)
        }
        return { status: 'error' as const, error }
      }
      if (result.status === 'pending') {
        await tx.pdf.pending(v.id, result.jobId)
        return result.pageCount
          ? { status: 'pending' as const, pageCount: result.pageCount }
          : { status: 'pending' as const }
      }
      await tx.pdf.stage(
        v.id,
        result.pages.map(({ text }) => text),
        result.credits
      )
      return { status: result.status, pages: result.pages, usage: { source, credits: result.credits } }
    })
    if (saved.status === 'error') throw saved.error
    return saved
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
      if (v.preparation === 'worker-cloud' && pluginFor(v.name).supportsPdfSelection) {
        const failure = failedPlan.safeParse(payload).data
        if (failure?.digest === v.digest) throw new PlanError(failure.planFailure)
      }
      // 每次确认都复制到独立路径。先固定这一份字节再校验，迟到的复制不能覆盖已确认的版本。
      const objectKey = originalKey(v.documentId, v.id, v.leaseId)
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
          const stored = (await tx.pdf.recognized(v.id))?.recognized
          const selection = v.pdfSelection
          if (
            !stored ||
            pages.length !== (selection?.pageCount ?? stored.length) ||
            stored.length !== (selection?.pages.length ?? pages.length) ||
            stored.some((text, i) => pages[selection ? selection.pages[i] - 1 : i].text !== text)
          )
            throw new HttpError(400, '云端解析结果与分片不匹配')
        }
        if (pages) await tx.pdf.save(v.id, pages, sourceText(pages))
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
        // 原件存储暂时不可用时，同一请求补传仍可使用已确认的识别结果。
        if (current.preparation === 'worker-cloud' && cause.status !== 503) await tx.pdf.clearRecognition(v.id)
        await tx.save(current)
      })
      throw cause
    }
  }

  // 每次请求只领取一批。文件和模型调用全部留在事务外。
  async function processVersion(userId: string, versionId: string, offset: number, resume = false) {
    const task = await retryDatabase(() =>
      store.atomic(userId, async (tx) => {
        const v = await tx.version(id.parse(versionId))
        if (offset > v.completedChunks) throw new HttpError(409, '分片顺序不一致，请重新导入')
        if (v.status === 'ready' || v.status === 'superseded') return { v }
        if (!v.uploaded || !v.totalChunks) throw new HttpError(409, '请重新上传原件')
        if (v.indexProfile !== indexProfile) throw new HttpError(409, '索引配置已变更，请重新导入')
        // 只有用户主动续跑才能重启失败版本。迟到的旧批次只读取已提交进度。
        if (offset < v.completedChunks || (v.status === 'failed' && !resume)) return { v }
        if (!canResume(v)) throw new HttpError(409, '无法继续处理该版本')
        const now = clock()
        if (v.leaseUntil && +v.leaseUntil > now) {
          // 刷新前的请求可能仍在写入。等租约到期后再查原偏移，避免重复计算。
          if (resume)
            throw Object.assign(new HttpError(429, '当前批次仍在处理中，请稍后重试'), {
              retryAfterMs: +v.leaseUntil - now
            })
          return { v }
        }
        if ((await tx.running(new Date(now))) >= 2) throw new HttpError(429, '同时最多处理两份文档，请稍后重试')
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
        store.atomic(userId, async (tx) => {
          const current = await tx.version(v.id)
          // COMMIT 的回包可能丢失。进度已推进时直接返回，不能覆盖下一批的租约。
          if (current.completedChunks > offset) return progress(current)
          checkClaim(current, v.leaseId, clock())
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
      const cause = error as { statusCode?: number; retryAfterMs?: number } | undefined
      const limited = cause?.statusCode === 429 || (error instanceof HttpError && error.status === 429)
      const message =
        error instanceof HttpError ? error.message : limited ? '向量服务限流，请稍后重试' : '处理失败，请稍后重试'
      // 限流时先提交租约释放和原偏移，再向浏览器返回 429。等待期间不占用并发名额。
      const saved = await commit(async (_, current) => {
        current.status = limited ? 'pending' : 'failed'
        current.errorCode = message
      })
      if (limited) throw Object.assign(new HttpError(429, message), { retryAfterMs: cause?.retryAfterMs })
      return saved
    }
  }

  return {
    signPlan,
    recognize,
    status: (userId: string, versionId: string) =>
      store.atomic(userId, async (tx) => progress(await tx.version(id.parse(versionId)), clock())),
    complete,
    processVersion,
    authorize
  }
}

export const imports = createImports({
  cloud: cloudPdf,
  store: documentStore,
  files: documentStorage,
  embed: embedDocuments
})
