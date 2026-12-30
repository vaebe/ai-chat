import { ApiError } from '@/lib/request'
import type { KnowledgeCitation } from '@/app/ai/knowledge/types'

type Location = Pick<KnowledgeCitation, 'headingPath' | 'page' | 'paragraph'>
export function documentLocation({ headingPath, page, paragraph }: Location) {
  return [headingPath, page && `第 ${page} 页`, paragraph && `第 ${paragraph} 段`].filter(Boolean).join(' · ')
}

export type Excerpt = Location & { name: string; text: string; outdated: boolean }

export function excerptUnavailable(error: unknown) {
  return error instanceof ApiError && (error.statusCode === 404 || error.statusCode === 410)
}
