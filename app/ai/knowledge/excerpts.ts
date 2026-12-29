import { request, ApiError } from '@/lib/request'
import { type ApiResponse } from '@/lib/http'
import type { KnowledgeCitation } from '@/app/ai/knowledge/types'

type Location = Pick<KnowledgeCitation, 'headingPath' | 'page' | 'paragraph'>
export function documentLocation({ headingPath, page, paragraph }: Location) {
  return [headingPath, page && `第 ${page} 页`, paragraph && `第 ${paragraph} 段`].filter(Boolean).join(' · ')
}

type Excerpt = Location & { name: string; text: string; outdated: boolean }
export async function readExcerpt(
  type: 'citations' | 'candidates',
  messageId: string,
  ref: string
): Promise<ApiResponse<Excerpt>> {
  try {
    return await request.get<Excerpt>(
      `/api/knowledge/${type}/${encodeURIComponent(messageId)}/${encodeURIComponent(ref)}`
    )
  } catch (error) {
    if (error instanceof ApiError && (error.code === 404 || error.code === 410))
      return { code: error.code, msg: '来源不可用' }
    throw error
  }
}
