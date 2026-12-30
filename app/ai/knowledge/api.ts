import { request } from '@/lib/request'
import type { RetrievalPreview } from './types'

export type RetrievalTestResult = { report: RetrievalPreview; notice?: string }

export function testRetrieval(input: { baseId: string; query: string }) {
  return request.post<RetrievalTestResult>('/api/knowledge/search', input)
}
