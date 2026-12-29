import { getFileHash, uploadFile } from '@/lib/browser-upload'
import { pdfCloudDisabled, pluginFor, validateUpload, type ParseMode } from './formats.ts'
import { makePlan, type Section } from './split.ts'
import { pdfPageSequence, type CloudSource, type PdfInspection, type PdfPage } from './pdf.ts'
import { browserResultBytes, planBytes, PlanError } from './limits.ts'
import type { ImportResult, UploadTicket, PageCounts } from '../types.ts'
import { indexBatches, type BatchProgress, type Checkpoint } from './index-batches.ts'
import { HttpError, resultOf } from '@/lib/http'

export type ImportInput = {
  file: File
  target: { requestId: string; name: string; baseId: string; documentId?: string; retryVersionId?: string }
  mode: ParseMode
  cloudSource: CloudSource | null
}
// 识别失败才把本地页交回当前标签页。重试时无需保留原件或重新执行 PDF.js。
type CloudCheckpoint = Omit<ImportInput, 'file'> & {
  size: number
  digest: string
  inspection: PdfInspection | null
}
type CloudUsage = { source: CloudSource; credits: number | null }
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

async function postKnowledge<T>(url: string, init: RequestInit, request: typeof fetch, notify?: Notify) {
  const response = await request(url, { ...init, method: 'POST' })
  const payload = await response.json().catch(() => {
    throw new Error('导入服务暂时不可用，请稍后重试')
  })
  if (payload?.code) {
    if (payload.usage) notify?.({ stage: 'cloud', usage: payload.usage })
    throw Object.assign(new HttpError(payload.code, payload.msg || '暂时无法读取资料'), {
      retryable: payload.retryable
    })
  }
  return resultOf<T>(payload)
}

function canRetryCloud(error: unknown, renew = false) {
  if (!(error instanceof HttpError)) return true
  if ('retryable' in error && error.retryable === false) return false
  return error.status === 429 || error.status >= 500 || (renew && error.status === 409)
}

type CloudResponse =
  { status: 'pending'; pageCount?: number } | { status: 'ready'; pages: PdfPage[]; usage: CloudUsage }
async function recognize(url: string, request: typeof fetch, notify: Notify, expected?: number) {
  for (;;) {
    const result = await postKnowledge<CloudResponse>(url + '/recognize', {}, request, notify)
    if (result.status === 'ready') {
      notify({ stage: 'cloud', usage: result.usage })
      return pdfPageSequence(result.pages, expected)
    }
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

export async function importFile(input: WorkerInput, notify: Notify, request = fetch) {
  const onBatch = (progress: BatchProgress) => notify({ stage: 'index', progress })
  if ('resume' in input) return indexBatches(input.resume, onBatch, true, request)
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
  const post = <T>(url: string, value: unknown) =>
    postKnowledge<T>(url, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }, request)
  const ticket = await post<UploadTicket>('/api/knowledge/uploads', {
    ...target,
    size,
    digest,
    preparation: local ? 'worker' : 'worker-cloud',
    cloudSource: local ? undefined : cloudSource,
    pdfSelection
  }).catch((error) => {
    if (!('file' in input) && canRetryCloud(error)) notify({ stage: 'cloud', retryCloud: input })
    if (!inspection || !(error instanceof HttpError) || error.status !== pdfCloudDisabled) throw error
    throw new Error('云端解析未启用，以下页面需要识别。' + recognitionDetails(inspection.needsRecognition))
  })
  if (ticket.url && 'file' in input) {
    notify({ stage: 'upload', documentId: ticket.documentId, cloudVersionId: local ? undefined : ticket.versionId })
    await uploadFile({ url: ticket.url, headers: ticket.headers }, input.file, request)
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
        true,
        request
      )
    throw new Error('已有未完成的导入，请检查文档状态')
  }
  const url = '/api/knowledge/uploads/' + encodeURIComponent(ticket.versionId)
  if (plan === null) {
    const { versionId, documentId } = ticket
    notify({ stage: 'cloud', cloudVersionId: versionId, documentId })
    const recognized = await recognize(url, request, notify, inspection?.needsRecognition.length).catch((error) => {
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
      await post(url + '/complete', { digest, planFailure: error.reason })
      throw error
    }
  }
  notify({ stage: 'submit' })
  let result: ImportResult
  if (plan.size <= browserResultBytes) {
    result = await postKnowledge<ImportResult>(url + '/complete', { body: plan }, request)
  } else {
    // 大分片文件同原件一样签名直传，避免超过函数请求体限制。
    const planFile = { size: plan.size, digest: await getFileHash(plan) }
    const signed = await post<{ url: string; headers: Record<string, string> }>(url + '/plan', planFile)
    await uploadFile(signed, plan, request)
    result = await post<ImportResult>(url + '/complete', { planFile })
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
    false,
    request
  )
}
