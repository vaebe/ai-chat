import 'server-only'
import { gateway } from '@ai-sdk/gateway'
import {
  smoothStream,
  wrapLanguageModel,
  type LanguageModelMiddleware,
  type TextStreamPart,
  type ToolSet,
  type UIMessageStreamWriter
} from 'ai'
import { getReasoningEfforts } from '@/app/ai/reasoning'
import type { Turn } from '@/app/api/chat/turns'
import type { TurnSources } from './tools/sources.ts'
import type { prepareHistory } from './history.ts'
import type { ChatInput } from './request.ts'
import { summaryProvider } from './thinking-summary.ts'

export type ChatContext = {
  writer: UIMessageStreamWriter
  input: ChatInput
  turn: Turn
  context: Awaited<ReturnType<typeof prepareHistory>>
  tools: ToolSet
  instructions: string
  overhead: { system: number; tools: number }
  budget: number
  controller: AbortController
  sources: TurnSources
}

// 同一条回答可能有多个文本块。只暂存可能是标签开头的几个字符，其余正文立即返回。
function assistantText() {
  let pending = ''
  let depth = 0
  return {
    write(text: string) {
      let visible = ''
      for (const char of text) {
        if (char === '<') {
          if (!depth) visible += pending
          pending = '<'
          continue
        }
        pending += char
        if (pending === '<think>') depth++
        else if (depth && pending === '</think>') depth--
        else if ('<think>'.startsWith(pending) || (depth && '</think>'.startsWith(pending))) continue
        else if (!depth) visible += pending
        pending = ''
      }
      return visible
    },
    get tail() {
      return depth ? '' : pending
    }
  }
}

function visibleText() {
  type Part = TextStreamPart<ToolSet>
  let text = assistantText()
  let end: Extract<Part, { type: 'text-end' }> | undefined
  return new TransformStream<Part, Part>({
    transform(part, controller) {
      // 上一块末尾的 "<" 可能是下一块标签的开头。整条回答结束仍未组成标签时才按正文发出。
      if (end && (part.type === 'text-start' || part.type === 'finish-step')) {
        if (part.type === 'finish-step') {
          controller.enqueue({ type: 'text-delta', id: end.id, text: text.tail })
          text = assistantText()
        }
        controller.enqueue(end)
        end = undefined
      }
      if (part.type === 'text-end' && text.tail) end = part
      else if (part.type === 'text-delta') {
        const visible = text.write(part.text)
        if (visible) controller.enqueue({ ...part, text: visible })
      } else controller.enqueue(part)
    }
  })
}

export function modelSettings(
  { model, reasoningEffort }: ChatInput,
  abortSignal: AbortSignal,
  guard: LanguageModelMiddleware
) {
  const efforts = getReasoningEfforts(model)
  const provider = efforts.length && reasoningEffort !== 'none' ? summaryProvider(model) : undefined
  return {
    model: wrapLanguageModel({ model: gateway(model), middleware: guard }),
    reasoning: reasoningEffort && efforts.includes(reasoningEffort) ? reasoningEffort : undefined,
    include: { rawChunks: !!provider },
    providerOptions: {
      ...(provider === 'openai' && { openai: { reasoningSummary: 'auto' } }),
      ...(provider === 'google' && { google: { thinkingConfig: { includeThoughts: true } } })
    },
    experimental_transform: [visibleText, smoothStream()],
    abortSignal,
    // SDK 默认错误日志可能包含请求体，错误转换成用户可读信息后再发送。
    onError: () => {}
  }
}

// SDK 合并多步用量时可能把某一步的缺项当成 0。逐步核对，断流或缺项时保留未知。
export function answerUsage(submitted: number, steps: { inputTokens?: number; outputTokens?: number }[]) {
  function total(key: 'inputTokens' | 'outputTokens') {
    if (!submitted || steps.length !== submitted) return
    let sum = 0
    for (const step of steps) {
      const value = step[key]
      if (value === undefined || !Number.isInteger(value) || value < 0) return
      sum += value
    }
    return sum
  }
  const inputTokens = total('inputTokens')
  const outputTokens = total('outputTokens')
  const totalTokens = inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined
  return { inputTokens, outputTokens, totalTokens }
}
