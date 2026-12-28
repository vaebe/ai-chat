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
  ref: string,
  request = fetch
): Promise<ApiResponse<Excerpt>> {
  const result = await request(`/api/knowledge/${type}/${encodeURIComponent(messageId)}/${encodeURIComponent(ref)}`, {
    cache: 'no-store'
  })
  if (result.status === 404 || result.status === 410) return { code: result.status, msg: '来源不可用' }
  if (!result.ok) throw new Error('暂时无法读取原文')
  return result.json()
}
