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
  const efforts = getReasoningEfforts(model)
  const canSummarize = efforts.length > 0 && reasoningEffort !== 'none'
  const openai = canSummarize && model.startsWith('openai/')
  const gemini = canSummarize && model.startsWith('google/gemini-')
  return {
    model: wrapLanguageModel({ model: gateway(model), middleware: [reasoning, guard] }),
    reasoning: reasoningEffort && efforts.includes(reasoningEffort) ? reasoningEffort : undefined,
    include: { rawChunks: openai || gemini },
    providerOptions: {
      ...(openai && { openai: { reasoningSummary: 'auto' } }),
      ...(gemini && { google: { thinkingConfig: { includeThoughts: true } } })
    },
    experimental_transform: smoothStream(),
    abortSignal,
    // SDK 默认错误日志可能包含请求体，错误转换成用户可读信息后再发送。
    onError: () => {}
  }
}
