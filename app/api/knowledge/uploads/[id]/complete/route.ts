import { knowledgeError } from '@/app/api/knowledge/response'
import { readJson, requireSameOrigin, HttpError, missing } from '@/lib/http'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { hash } from 'node:crypto'
import { z } from 'zod'
import { pluginFor } from '@/app/ai/knowledge/import/formats'
import { PlanError } from '@/app/ai/knowledge/import/limits'
import { sourceText } from '@/app/ai/knowledge/import/split'
import { withImportTransaction } from '@/app/api/knowledge/documents'
import {
  id,
  claim,
  release,
  checkClaim,
  importResult,
  uploadLifetime,
  type Version
} from '@/app/api/knowledge/versions'
import { downloadDocument, originalKey, temporaryKey, planKey, readOriginal } from '@/app/api/knowledge/storage'
import { getKnowledgeDocuments } from '@/lib/object-storage'
import { planFile, validatePlan, validateRecognition } from '../../validate-plan'

export const maxDuration = 300

const failedPlan = z.strictObject({
  digest: z.string(),
  planFailure: z.enum(['empty', 'characters', 'chunks', 'size'])
})

async function readPlan(v: Version, payload: unknown) {
  if (!payload || typeof payload !== 'object' || !('planFile' in payload)) return payload
  const file = planFile.parse(payload.planFile)
  const raw = await downloadDocument(planKey(v, file.digest), file.size)
  if (raw.length !== file.size || hash('sha256', raw) !== file.digest) throw new HttpError(400, '分片文件校验失败')
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    throw new HttpError(400, '分片文件无效，请重新导入')
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireSameOrigin(request)
    const userId = await requireUserId()
    const versionId = id.parse((await params).id)
    const payload = await readJson(request)
    const data = await complete(userId, versionId, payload)
    return sendJson({ data })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}

async function complete(userId: string, versionId: string, payload: unknown) {
  const reserved = await withImportTransaction(userId, async (tx) => {
    const v = await tx.version(versionId)
    if (v.uploaded) return { v, claimed: false }
    const now = Date.now()
    if (+v.createdAt + uploadLifetime <= now) return missing()
    if (!v.uploadUntil || +v.uploadUntil <= now) throw new HttpError(409, '上传授权已过期，请重新申请上传')
    if (v.leaseUntil && +v.leaseUntil > now) return { v, claimed: false }
    if (v.preparation === 'worker-cloud' && !(await tx.pdf.state(v.id))?.staged)
      throw new HttpError(409, '未收到识别结果，请检查原任务')
    claim(v, now)
    v.status = 'uploading'
    await tx.saveProgress(v)
    return { v, claimed: true }
  })
  const { v } = reserved
  if (!reserved.claimed) return importResult(v, true)
  try {
    if (v.preparation === 'worker-cloud' && pluginFor(v.name).supportsPdfSelection) {
      const failure = failedPlan.safeParse(payload).data
      if (failure?.digest === v.digest) throw new PlanError(failure.planFailure)
    }
    // 每次确认都复制到独立路径。先固定这一份字节再校验，迟到的复制不能覆盖已确认的版本。
    const objectKey = originalKey(v.documentId, v.id, v.leaseId)
    await getKnowledgeDocuments().copy(temporaryKey(v.id), objectKey, { timeout: 45_000 })
    const bytes = await readOriginal(v, objectKey)
    const plan = await readPlan(v, payload)
    const { chunks, pages } = validatePlan(v.name, v.digest, bytes, plan, v.preparation === 'worker-cloud')
    return await withImportTransaction(userId, async (tx) => {
      const current = await tx.version(v.id)
      checkClaim(current, v.leaseId, Date.now())
      if (pages && v.preparation === 'worker-cloud') {
        const stored = (await tx.pdf.recognized(v.id))?.recognized
        validateRecognition(pages, v.pdfSelection, stored)
      }
      if (pages) await tx.pdf.save(v.id, pages, sourceText(pages))
      await tx.persistChunks(current, chunks)
      current.totalChunks = chunks.length
      // 只有通过校验且仍持有租约的副本才会被索引和预览。保留授权时间供清理任务使用。
      current.objectKey = objectKey
      current.uploaded = true
      current.status = 'pending'
      release(current)
      await tx.saveProgress(current)
      return importResult(current, false)
    })
  } catch (error) {
    const cause =
      error instanceof HttpError
        ? error
        : error instanceof z.ZodError || error instanceof SyntaxError
          ? new HttpError(400, '分片信息无效，请重新导入')
          : new HttpError(503, '原件保存失败，请重新上传')
    await withImportTransaction(userId, async (tx) => {
      const current = await tx.version(v.id)
      checkClaim(current, v.leaseId, Date.now())
      release(current)
      current.status = 'failed'
      current.errorCode = cause.message
      // 原件存储暂时不可用时，同一请求补传仍可使用已确认的识别结果。
      if (current.preparation === 'worker-cloud' && cause.status !== 503) await tx.pdf.clearRecognition(v.id)
      await tx.saveProgress(current)
    })
    throw cause
  }
}
