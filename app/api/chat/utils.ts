import { getAiMessages } from '@/lib/ai-message'
import { reasoningEffortSchema } from '@/lib/ai-reasoning'
import { createUIMessageStream, createUIMessageStreamResponse, type UIMessage } from 'ai'
import { z } from 'zod'

export const ChatRequestSchema = z.object({
  message: z.object({
    id: z.string().min(1),
    role: z.enum(['user', 'assistant', 'system']),
    parts: z.any().refine((val) => Array.isArray(val) && val.length > 0, {
      message: 'parts must be a non-empty array'
    }),
    metadata: z.any().optional()
  }),
  id: z.string().min(1),
  timestamp: z.number().int().positive(),
  date: z.string().min(1, 'date cannot be empty'),
  model: z.string().min(1),
  reasoningEffort: reasoningEffortSchema.optional(),
  userTools: z
    .object({
      enableWebSearch: z.boolean().optional()
    })
    .optional()
})

// 获取对话历史数据
export async function loadChatHistory(id: string) {
  const { code, data, msg } = await getAiMessages(id)

  if (code !== 0) {
    return { code, data: [], msg }
  }

  const list = (data?.messages ?? []).map((item) => ({
    id: item.id,
    role: item.role,
    metadata: JSON.parse(item.metadata ?? '{}'),
    parts: JSON.parse(item.parts)
  })) as UIMessage[]

  return { code, data: list, msg }
}

// 错误提示也作为普通文本消息展示。
export function createErrorStreamResponse(msg: string) {
  const stream = createUIMessageStream({
    execute({ writer }) {
      const textId = 'txt-0'
      writer.write({ type: 'start' })
      writer.write({ type: 'start-step' })
      writer.write({ type: 'text-start', id: textId })
      writer.write({ type: 'text-delta', id: textId, delta: msg })
      writer.write({ type: 'text-end', id: textId })
      writer.write({ type: 'finish-step' })
      writer.write({ type: 'finish', finishReason: 'stop' })
    }
  })

  return createUIMessageStreamResponse({ stream })
}
