import { request } from '@/lib/request'
import type { AiConversation, ConversationListItem } from './conversation'
import type { ClientMessage } from './context/chat-state'
import type { KnowledgeScope } from './knowledge/types'
import type { ChatModel } from './store/input-store'
import type { authorizeAttachments } from './server/attachments'
import type { uploadInput } from './message-parts'
import type { z } from 'zod'
import type { TurnKey, TurnStatus } from '@/app/api/chat/turns'

type TurnRequest = Pick<TurnKey, 'id' | 'turnId'>

export function getTurnStatus(key: TurnRequest) {
  return request.get<{ status: TurnStatus }>(`/api/chat/turns/status?${new URLSearchParams(key)}`)
}

export function cancelTurn(key: TurnRequest) {
  return request.post<{ status: TurnStatus }>('/api/chat/turns/cancel', key)
}

export function getAiConversationList(offset: number) {
  return request.get<{ list: ConversationListItem[]; hasMore: boolean }>(`/api/chat/conversations?offset=${offset}`)
}

export function createAiConversation(input: { baseId: string | null }) {
  return request.post<AiConversation & KnowledgeScope>('/api/chat/conversations', input)
}

export function getAiMessages(id: string) {
  return request.get<AiConversation & KnowledgeScope & { messages: ClientMessage[] }>(
    `/api/chat/conversations/${encodeURIComponent(id)}`
  )
}

export function updateAiConversation(id: string, input: { name?: string; desc?: string }) {
  return request.post<null>(`/api/chat/conversations/${encodeURIComponent(id)}`, input)
}

export function removeAiConversation(id: string) {
  return request.post<null>(`/api/chat/conversations/${encodeURIComponent(id)}/delete`)
}

export function generateAiConversationTitle(id: string) {
  return request.post<{ name: string; desc: string } | null>(`/api/chat/conversations/${encodeURIComponent(id)}/title`)
}

export function updateConversationKnowledge(id: string, input: { baseId: string | null; expectedRevision: number }) {
  return request.post<KnowledgeScope>(`/api/chat/conversations/${encodeURIComponent(id)}/knowledge`, input)
}

export async function getAiGatewayModels(signal: AbortSignal): Promise<ChatModel[]> {
  const { data: models } = await request.get<ChatModel[]>('/api/models', { signal })
  if (!Array.isArray(models) || !models.length) throw new Error('没有可用的模型')

  return models
}

type Tickets = Awaited<ReturnType<typeof authorizeAttachments>>

export function requestAttachmentTickets(
  input: z.input<typeof uploadInput>,
  sendRequest: typeof fetch,
  signal?: AbortSignal
) {
  return request.post<Tickets>('/api/chat/attachments', input, { fetch: sendRequest, signal })
}
