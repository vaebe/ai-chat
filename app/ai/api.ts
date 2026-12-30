import { request } from '@/lib/request'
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
