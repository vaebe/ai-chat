import { z } from 'zod'
import { reasoningEffortSchema } from '@/app/ai/reasoning'
import { HttpError } from '@/lib/http'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'
import { checkRevision } from '@/app/ai/knowledge/server/scope'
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
  publicQuery: z.string().trim().min(1).max(200).optional(),
  scopeRevision: z.number().int().nonnegative().optional()
})
export type ChatInput = z.infer<typeof ChatRequestSchema>

export function validateQuestion(input: ChatInput, scope: KnowledgeScope) {
  checkRevision(scope, input.scopeRevision)
  if (input.publicQuery && scope.knowledgeMode !== 'mixed') throw new HttpError(400, '当前模式不支持公开搜索')
  const question = input.message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
  if (
    scope.knowledgeMode !== 'off' &&
    (input.message.parts.some((part) => part.type === 'file') || !question.trim() || question.length > 1800)
  )
    throw new HttpError(400, '选库后只支持 1 至 1800 字的文本问题')
  return question
}
