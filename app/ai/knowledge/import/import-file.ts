import { getFileHash, uploadFile } from '@/lib/browser-upload'
import { pluginFor, validateUpload, type ParseMode } from './formats.ts'
import { makePlan } from './split.ts'
import { pdfPages, type PdfPage } from './pdf.ts'
import { browserResultBytes, planBytes } from './limits.ts'
import type { ImportResult, UploadTicket, VersionProgress } from '../types.ts'
import { resultOf } from '@/lib/http'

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
  return resultOf<T>(payload)
}

type CloudResponse = { status: 'pending' } | { status: 'ready'; pages: PdfPage[] }
async function recognize(url: string, request: typeof fetch) {
  for (;;) {
    const result = await postKnowledge<CloudResponse>(url + '/recognize', {}, request)
    if (result.status === 'ready') return pdfPages(result.pages)
    await new Promise((resolve) => setTimeout(resolve, 5000))
  }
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
  function split(source: NonNullable<typeof content>) {
    notify('正在分片')
    const plan = new File([JSON.stringify(makePlan(target.name, source, digest))], 'plan.json', {
      type: 'application/json'
    })
    if (plan.size > planBytes) throw new Error('文档结构过大，请拆分后导入')
    return plan
  }
  // 本地可完成的检查都在申请上传前做，避免空片段等错误留下待提交版本。
  let plan = content === null ? null : split(content)
  const post = <T>(url: string, value: unknown) =>
    postKnowledge<T>(url, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }, request)
  const ticket = await post<UploadTicket>('/api/knowledge/uploads', {
    ...target,
    size: file.size,
    digest,
    preparation: content === null ? 'worker-cloud' : 'worker'
  })
  if (!ticket.url) {
    if (ticket.status === 'ready') return ticket
    throw new Error('已有未完成的导入，请检查文档状态')
  }
  const url = '/api/knowledge/uploads/' + encodeURIComponent(ticket.versionId)
  notify('正在上传原件')
  await uploadFile({ url: ticket.url, headers: ticket.headers }, file, request)
  if (plan === null) {
    notify('云端正在识别')
    plan = split(await recognize(url, request))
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
