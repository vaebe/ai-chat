import { z } from 'zod'
import { reasoningEffortSchema } from '@/app/ai/reasoning'
import { chatParts } from '@/app/ai/message-parts'

const id = z.string().trim().min(1).max(128)
export const turnKey = z.object({ id, turnId: id })

// 仅接收当前一条用户消息。来源、工具结果、范围和身份均由服务端生成。
export const ChatRequestSchema = z.object({
  id,
  message: z.object({ id, role: z.literal('user'), parts: chatParts }),
  timestamp: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/),
  model: z.string().trim().min(1).max(256),
  reasoningEffort: reasoningEffortSchema.optional(),
  userTools: z.object({ enableWebSearch: z.boolean().optional() }).optional(),
  scopeRevision: z.number().int().nonnegative().optional()
})
export type ChatInput = z.infer<typeof ChatRequestSchema>
