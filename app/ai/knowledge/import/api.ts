import { request } from '@/lib/request'
import type { ImportResult, UploadTicket, VersionProgress } from '../types'
import type { CloudSource, PdfPage, PdfSelection } from './pdf'
import type { PlanError } from './limits'

export type UploadTarget = {
  requestId: string
  name: string
  baseId: string
  documentId?: string
  retryVersionId?: string
}
type UploadInfo = UploadTarget & {
  size: number
  digest: string
  preparation: 'worker' | 'worker-cloud'
  uploadedInTab?: true
  cloudSource?: CloudSource | null
  pdfSelection?: PdfSelection
}

const uploads = '/api/knowledge/uploads'
function uploadPath(versionId: string) {
  return uploads + '/' + encodeURIComponent(versionId)
}

export function authorizeUpload(info: UploadInfo) {
  return request.post<UploadTicket>(uploads, info)
}

export type CloudUsage = { source: CloudSource; credits: number | null }
type Recognition = { status: 'pending'; pageCount?: number } | { status: 'ready'; pages: PdfPage[]; usage: CloudUsage }

export function recognizeUpload(versionId: string) {
  return request.post<Recognition>(uploadPath(versionId) + '/recognize')
}

type PlanFile = { size: number; digest: string }
export function signPlan(versionId: string, planFile: PlanFile) {
  return request.post<{ url: string; headers: Record<string, string> }>(uploadPath(versionId) + '/plan', planFile)
}

type Completion = File | { planFile: PlanFile } | { digest: string; planFailure: PlanError['reason'] }
export function completeUpload(versionId: string, body: Completion) {
  return request.post<ImportResult>(uploadPath(versionId) + '/complete', body)
}

function versionPath(versionId: string) {
  return '/api/knowledge/versions/' + encodeURIComponent(versionId)
}

export function processBatch(versionId: string, input: { offset: number; resume?: boolean; autoRetry?: boolean }) {
  return request.post<VersionProgress>(versionPath(versionId) + '/process', input)
}

export function pauseBatch(versionId: string, offset: number) {
  return request.post<VersionProgress>(versionPath(versionId) + '/pause', { offset })
}
