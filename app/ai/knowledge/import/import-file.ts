import { getFileHash, uploadFile } from '@/lib/browser-upload'
import { pdfCloudDisabled, pluginFor, validateUpload, type ParseMode } from './formats.ts'
import { makePlan, type Section } from './split.ts'
import { pdfPageSequence, type CloudSource, type PdfInspection } from './pdf.ts'
import { planBytes, PlanError } from './limits.ts'
import type { ImportResult, PageCounts } from '../types.ts'
import { indexBatches, type BatchProgress, type Checkpoint } from './index-batches.ts'
import { MAX_BODY_SIZE } from '@/lib/http'
import { ApiError } from '@/lib/request'
import {
  authorizeUpload,
  recognizeUpload,
  signPlan,
  completeUpload,
  type UploadTarget,
  type CloudUsage
} from './api.ts'

export type ImportInput = {
  file: File
  target: UploadTarget
  mode: ParseMode
  cloudSource: CloudSource | null
}
// 识别失败才把本地页交回当前标签页。重试时无需保留原件或重新执行 PDF.js。
type CloudCheckpoint = Omit<ImportInput, 'file'> & {
  size: number
  digest: string
  inspection: PdfInspection | null
}
export type ImportUpdate = {
  stage: 'read' | 'prepare' | 'upload' | 'cloud' | 'split' | 'submit' | 'index'
  pages?: PageCounts
  usage?: CloudUsage
  progress?: BatchProgress
  documentId?: string
  cloudVersionId?: string
  retryCloud?: CloudCheckpoint
}
export type ImportEvent = ImportUpdate | { result: ImportResult } | { error: string }
export type WorkerInput = ImportInput | CloudCheckpoint | { resume: Checkpoint }
type Notify = (update: ImportUpdate) => void

function canRetryCloud(error: unknown, renew = false) {
  if (!(error instanceof ApiError)) return true
  if (error.data && typeof error.data === 'object' && 'retryable' in error.data && error.data.retryable === false)
    return false
  return error.code === -1 || error.code === 429 || error.code >= 500 || (renew && error.code === 409)
}

async function recognize(versionId: string, notify: Notify, expected?: number) {
  for (;;) {
    const { data: result } = await recognizeUpload(versionId)
    if (result.status === 'ready') {
      notify({ stage: 'cloud', usage: result.usage })
      return pdfPageSequence(result.pages, expected)
    }
    if (result.status !== 'pending') throw new Error('云端识别进度异常，请检查文档状态')
    if (result.pageCount && !expected) {
      expected = result.pageCount
      notify({ stage: 'cloud', pages: { total: expected, cloud: expected } })
    }
    await new Promise((resolve) => setTimeout(resolve, 5000))
  }
}

function recognitionDetails(pages: PdfInspection['needsRecognition']) {
  const ranges: { start: number; end: number; reason: string }[] = []
  for (const { page, reason } of pages) {
    const last = ranges.at(-1)
    if (last && last.reason === reason && last.end + 1 === page) last.end = page
    else ranges.push({ start: page, end: page, reason })
  }
  return ranges
    .map(({ start, end, reason }) => `第 ${start === end ? start : start + '–' + end} 页（${reason}）`)
    .join('、')
}

export async function importFile(input: WorkerInput, notify: Notify) {
  const onBatch = (progress: BatchProgress) => notify({ stage: 'index', progress })
  if ('resume' in input) return indexBatches(input.resume, onBatch, true)
  const { target, mode, cloudSource } = input
  const size = 'file' in input ? input.file.size : input.size
  validateUpload(target.name, size)
  const plugin = pluginFor(target.name)
  if ('file' in input) notify({ stage: 'read' })
  const content = 'file' in input ? await plugin.read(input.file, mode) : input.inspection
  const local = typeof content === 'string' || Array.isArray(content)
  const inspection = local ? null : content
  const pages = inspection
    ? { total: inspection.pageCount, cloud: inspection.needsRecognition.length }
    : plugin.output === 'pages' && Array.isArray(content)
      ? { total: content.length, cloud: 0 }
      : undefined
  if ('file' in input) notify({ stage: 'prepare', pages })
  const digest = 'file' in input ? await getFileHash(input.file) : input.digest
  function split(source: string | Section[]) {
    notify({ stage: 'split' })
    const plan = new File([JSON.stringify(makePlan(target.name, source, digest))], 'plan.json', {
      type: 'application/json'
    })
    if (plan.size > planBytes) throw new PlanError('size')
    return plan
  }
  // 本地可完成的检查都在申请上传前做，避免空片段等错误留下待提交版本。
  let plan = local ? split(content) : null
  const pdfSelection =
    inspection && inspection.needsRecognition.length < inspection.pageCount
      ? { pageCount: inspection.pageCount, pages: inspection.needsRecognition.map(({ page }) => page) }
      : undefined
  const { data: ticket } = await authorizeUpload({
    ...target,
    size,
    digest,
    preparation: local ? 'worker' : 'worker-cloud',
    cloudSource: local ? undefined : cloudSource,
    pdfSelection
  }).catch((error) => {
    if (!('file' in input) && canRetryCloud(error)) notify({ stage: 'cloud', retryCloud: input })
    if (!inspection || !(error instanceof ApiError) || error.code !== pdfCloudDisabled) throw error
    throw new Error('云端解析未启用，以下页面需要识别。' + recognitionDetails(inspection.needsRecognition))
  })
  if (ticket.url && 'file' in input) {
    notify({ stage: 'upload', documentId: ticket.documentId, cloudVersionId: local ? undefined : ticket.versionId })
    await uploadFile({ url: ticket.url, headers: ticket.headers }, input.file)
  } else if (!ticket.reuseUpload) {
    if (ticket.status === 'ready') return ticket
    if (ticket.totalChunks && ['failed', 'indexing', 'pending'].includes(ticket.status))
      return indexBatches(
        {
          id: ticket.versionId,
          documentId: ticket.documentId,
          totalChunks: ticket.totalChunks,
          completedChunks: ticket.completedChunks
        },
        onBatch,
        true
      )
    throw new Error('已有未完成的导入，请检查文档状态')
  }
  const { versionId, documentId } = ticket
  if (plan === null) {
    notify({ stage: 'cloud', cloudVersionId: versionId, documentId })
    const recognized = await recognize(versionId, notify, inspection?.needsRecognition.length).catch((error) => {
      if (error instanceof ApiError) {
        const details = error.data as { usage?: CloudUsage } | undefined
        if (details?.usage) notify({ stage: 'cloud', usage: details.usage })
      }
      if (canRetryCloud(error, true)) {
        notify({
          stage: 'cloud',
          retryCloud: {
            target: { ...target, documentId, retryVersionId: versionId },
            size,
            digest,
            inspection,
            mode,
            cloudSource
          }
        })
      }
      throw error
    })
    if (!inspection) notify({ stage: 'cloud', pages: { total: recognized.length, cloud: recognized.length } })
    try {
      let merged = recognized
      if (inspection && pdfSelection) {
        // 按原页码整页替换。两份结果分别未超限，合并后仍可能超过全文上限。
        pdfSelection.pages.forEach((page, index) => {
          inspection.pages[page - 1] = { page, text: recognized[index].text }
        })
        merged = pdfPageSequence(inspection.pages, inspection.pageCount)
      }
      plan = split(merged)
    } catch (error) {
      // 分片还会过滤页脚等内容。根据实际分片结果结束失败版本，避免替换被上传授权锁住。
      if (!plugin.supportsPdfSelection || !(error instanceof PlanError)) throw error
      await completeUpload(versionId, { digest, planFailure: error.reason })
      throw error
    }
  }
  notify({ stage: 'submit' })
  let result: ImportResult
  if (plan.size <= MAX_BODY_SIZE) {
    result = (await completeUpload(versionId, plan)).data
  } else {
    // 大分片文件同原件一样签名直传，避免超过函数请求体限制。
    const planFile = { size: plan.size, digest: await getFileHash(plan) }
    const { data: signed } = await signPlan(versionId, planFile)
    await uploadFile(signed, plan)
    result = (await completeUpload(versionId, { planFile })).data
  }
  if (result.status === 'ready') return result
  if (result.status !== 'pending' || !result.totalChunks) throw new Error('分片未确认，请重新导入')
  return indexBatches(
    {
      id: result.versionId,
      documentId: result.documentId,
      totalChunks: result.totalChunks,
      completedChunks: result.completedChunks ?? 0
    },
    onBatch,
    false
  )
}
