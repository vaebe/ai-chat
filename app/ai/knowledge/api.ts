import { ApiError, request } from '@/lib/request'
import type { BaseConfirmation, BaseInput, DocumentConfirmation } from '@/app/api/knowledge/bases'
import type { CloudSource } from './import/pdf'
import type { Excerpt } from './excerpts'
import type {
  ChunkPage,
  DocumentPreview,
  KnowledgeBase,
  KnowledgeDocument,
  RetrievalPreview,
  RetrievalReason
} from './types'

const bases = '/api/knowledge/bases'

export function listKnowledgeBases() {
  return request.get<KnowledgeBase[]>(bases)
}

export function createKnowledgeBase(input: BaseInput) {
  return request.post<null>(bases, input)
}

export function getKnowledgeBase(id: string) {
  return request.get<{ base: KnowledgeBase; documents: KnowledgeDocument[]; pdfCloud: CloudSource | null }>(
    `${bases}/${encodeURIComponent(id)}`
  )
}

export function updateKnowledgeBase(id: string, input: BaseInput) {
  return request.post<null>(`${bases}/${encodeURIComponent(id)}`, input)
}

export function deleteKnowledgeBase(id: string, expected: BaseConfirmation) {
  return request.post<null>(`${bases}/${encodeURIComponent(id)}/delete`, expected)
}

export function deleteKnowledgeDocument(id: string, expected: DocumentConfirmation) {
  return request.post<null>(`/api/knowledge/documents/${encodeURIComponent(id)}/delete`, expected)
}

export function isDeleteConflict(error: unknown) {
  return error instanceof ApiError && (error.statusCode === 404 || error.statusCode === 409)
}

export function previewKnowledgeDocument(versionId: string, page = 1) {
  return request.get<DocumentPreview>(`/api/knowledge/versions/${encodeURIComponent(versionId)}/preview?page=${page}`)
}

export function listKnowledgeChunks(baseId: string, versionId: string, target: string | number = 1) {
  const query = new URLSearchParams({ baseId })
  if (typeof target === 'string') query.set('chunkId', target)
  else query.set('page', String(target))
  return request.get<ChunkPage>(`/api/knowledge/versions/${encodeURIComponent(versionId)}/chunks?${query}`)
}

export function readExcerpt(type: 'citations' | 'candidates', messageId: string, ref: string) {
  return request.get<Excerpt>(`/api/knowledge/${type}/${encodeURIComponent(messageId)}/${encodeURIComponent(ref)}`)
}

export type RetrievalTestResult = { report: RetrievalPreview; reason?: RetrievalReason; notice?: string }

export function testRetrieval(input: { baseId: string; query: string }, signal: AbortSignal) {
  return request.post<RetrievalTestResult>('/api/knowledge/search', input, { signal })
}
