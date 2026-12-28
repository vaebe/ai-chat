import 'server-only'
import { gateway } from '@ai-sdk/gateway'
import {
  extractReasoningMiddleware,
  smoothStream,
  wrapLanguageModel,
  type LanguageModelMiddleware,
  type UIMessage,
  type UIMessageStreamWriter
} from 'ai'
import { getReasoningEfforts } from '@/app/ai/reasoning'
import type { Turn } from '@/app/ai/server/turns'
import type { ChatInput } from './request.ts'

export type ChatContext = {
  writer: UIMessageStreamWriter
  input: ChatInput
  turn: Turn
  history: UIMessage[]
  budget: number
  signal: AbortSignal
}

export function modelSettings(
  { model, reasoningEffort }: ChatInput,
  abortSignal: AbortSignal,
  guard: LanguageModelMiddleware
) {
  const reasoning = extractReasoningMiddleware({ tagName: 'think' })
  return {
    model: wrapLanguageModel({ model: gateway(model), middleware: [reasoning, guard] }),
    reasoning: reasoningEffort && getReasoningEfforts(model).includes(reasoningEffort) ? reasoningEffort : undefined,
    experimental_transform: smoothStream(),
    abortSignal,
    // SDK 默认错误日志可能包含请求体，错误转换成用户可读信息后再发送。
    onError: () => {}
  }
}
