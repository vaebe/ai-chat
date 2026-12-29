import { request } from '@/lib/request'
import type { ChatModel } from './store/input-store'
import type { authorizeAttachments } from './server/attachments'
import type { uploadInput } from './message-parts'
import type { z } from 'zod'

export async function getAiGatewayModels(signal: AbortSignal): Promise<ChatModel[]> {
  const { data: models } = await request.get<ChatModel[]>('/api/models', { signal })
  if (!Array.isArray(models) || !models.length) throw new Error('没有可用的模型')

  return models.map((model) => ({
    ...model,
    specification: {
      ...model.specification,
      apiProvider: model.specification.provider,
      provider: (model.specification.modelId || model.id).split('/')[0]?.toLowerCase() || ''
    }
  }))
}

type Tickets = Awaited<ReturnType<typeof authorizeAttachments>>

export function requestAttachmentTickets(
  input: z.input<typeof uploadInput>,
  sendRequest: typeof fetch,
  signal?: AbortSignal
) {
  return request.post<Tickets>('/api/chat/attachments', input, { fetch: sendRequest, signal })
}
