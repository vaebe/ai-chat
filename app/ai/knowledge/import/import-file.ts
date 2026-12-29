import { getFileHash, uploadFile } from '@/lib/browser-upload'
import { pdfCloudDisabled, pluginFor, validateUpload, type ParseMode } from './formats.ts'
import { makePlan, type Section } from './split.ts'
import { pdfPageSequence, type PdfInspection, type PdfPage } from './pdf.ts'
import { browserResultBytes, planBytes, PlanError } from './limits.ts'
import type { ImportResult, UploadTicket, VersionProgress } from '../types.ts'
import { HttpError, resultOf } from '@/lib/http'

export type ImportInput = {
  file: File
  target: { requestId: string; name: string; baseId: string; documentId?: string }
  mode: ParseMode
}
export type BatchProgress = Pick<VersionProgress, 'id' | 'completedChunks' | 'totalChunks'>
export type ImportEvent = { stage: string; progress?: BatchProgress } | { result: ImportResult } | { error: string }

async function postKnowledge<T>(url: string, init: RequestInit, request: typeof fetch) {
  const response = await request(url, { ...init, method: 'POST' })
  const payload = await response.json().catch(() => {
    throw new Error('导入服务暂时不可用，请稍后重试')
  })
  if (payload?.code === pdfCloudDisabled) throw new HttpError(pdfCloudDisabled, payload.msg)
  return resultOf<T>(payload)
}

type CloudResponse = { status: 'pending'; pageCount?: number } | { status: 'ready'; pages: PdfPage[] }
async function recognize(url: string, request: typeof fetch, notify: (stage: string) => void, expected?: number) {
  for (;;) {
    const result = await postKnowledge<CloudResponse>(url + '/recognize', {}, request)
    if (result.status === 'ready') return pdfPageSequence(result.pages, expected)
    if (result.pageCount && !expected) {
      expected = result.pageCount
      notify(`云端正在识别 ${expected} / ${expected} 页`)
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

export async function importFile(
  { file, target, mode }: ImportInput,
  notify: (stage: string, progress?: BatchProgress) => void,
  request = fetch
) {
  validateUpload(target.name, file.size)
  const plugin = pluginFor(target.name)
  notify('正在解析')
  const content = await plugin.read(file, mode)
  notify('正在准备原件')
  const digest = await getFileHash(file)
  function split(source: string | Section[]) {
    notify('正在分片')
    const plan = new File([JSON.stringify(makePlan(target.name, source, digest))], 'plan.json', {
      type: 'application/json'
    })
    if (plan.size > planBytes) throw new PlanError('size')
    return plan
  }
  // 本地可完成的检查都在申请上传前做，避免空片段等错误留下待提交版本。
  const local = typeof content === 'string' || Array.isArray(content)
  let plan = local ? split(content) : null
  const inspection = local ? null : content
  const pdfSelection =
    inspection && inspection.needsRecognition.length < inspection.pageCount
      ? { pageCount: inspection.pageCount, pages: inspection.needsRecognition.map(({ page }) => page) }
      : undefined
  const post = <T>(url: string, value: unknown) =>
    postKnowledge<T>(url, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }, request)
  const ticket = await post<UploadTicket>('/api/knowledge/uploads', {
    ...target,
    size: file.size,
    digest,
    preparation: local ? 'worker' : 'worker-cloud',
    pdfSelection
  }).catch((error) => {
    if (!inspection || !(error instanceof HttpError) || error.status !== pdfCloudDisabled) throw error
    throw new Error('云端解析未启用，以下页面需要识别。' + recognitionDetails(inspection.needsRecognition))
  })
  if (!ticket.url) {
    if (ticket.status === 'ready') return ticket
    throw new Error('已有未完成的导入，请检查文档状态')
  }
  const url = '/api/knowledge/uploads/' + encodeURIComponent(ticket.versionId)
  notify('正在上传原件')
  await uploadFile({ url: ticket.url, headers: ticket.headers }, file, request)
  if (plan === null) {
    notify(
      inspection ? `云端正在识别 ${inspection.needsRecognition.length} / ${inspection.pageCount} 页` : '云端正在识别'
    )
    const recognized = await recognize(url, request, notify, inspection?.needsRecognition.length)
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
  notify('正在提交分片')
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
  const path = '/api/knowledge/versions/' + encodeURIComponent(result.versionId) + '/process'
  // 每次 POST 直接写入一批向量。只有上一次明确成功，才发送下一批。
  let offset = 0
  while (offset < result.totalChunks) {
    notify('向量化 ' + offset + ' / ' + result.totalChunks + ' 段', {
      id: result.versionId,
      completedChunks: offset,
      totalChunks: result.totalChunks
    })
    const batch = await post<VersionProgress>(path, { offset })
    if (batch.status === 'failed') throw new Error(batch.error || '向量化失败，请重新导入')
    if (
      batch.id !== result.versionId ||
      batch.totalChunks !== result.totalChunks ||
      !Number.isSafeInteger(batch.completedChunks) ||
      batch.completedChunks <= offset ||
      batch.completedChunks > result.totalChunks ||
      batch.status !== (batch.completedChunks === result.totalChunks ? 'ready' : 'indexing')
    )
      throw new Error('文档处理进度异常，请重新导入')
    offset = batch.completedChunks
  }
  return { ...result, status: 'ready' as const }
}
