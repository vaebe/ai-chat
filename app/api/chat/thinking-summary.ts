import 'server-only'
import { z } from 'zod'
import type { UIMessageStreamWriter } from 'ai'

const openaiSummary = z.object({
  type: z.literal('response.reasoning_summary_text.delta'),
  delta: z.string()
})
const geminiSummary = z.object({
  candidates: z.array(
    z.object({
      content: z.object({ parts: z.array(z.object({ thought: z.boolean().optional(), text: z.string().optional() })) })
    })
  )
})
const geminiInteraction = z.object({
  event_type: z.literal('step.delta'),
  delta: z.object({
    type: z.literal('thought_summary'),
    content: z.object({ type: z.literal('text'), text: z.string() })
  })
})

export function summaryProvider(model: string) {
  if (model.startsWith('openai/')) return 'openai'
  if (model.startsWith('google/gemini-')) return 'google'
}

// 通用 reasoning-delta 也可能来自 <think> 或私有推理，只读原生协议中明确的公开摘要。
export function summaryDelta(model: string, raw: unknown) {
  const provider = summaryProvider(model)
  if (provider === 'openai') return openaiSummary.safeParse(raw).data?.delta
  if (provider === 'google') {
    const parts = geminiSummary.safeParse(raw).data?.candidates[0]?.content.parts
    if (!parts) return geminiInteraction.safeParse(raw).data?.delta.content.text
    return parts
      .filter((part) => part.thought === true)
      .map((part) => part.text)
      .join('')
  }
}

export function thinkingSummary(writer: UIMessageStreamWriter) {
  let text = ''
  const start = performance.now()
  const elapsed = () => Math.floor(performance.now() - start)
  let duration: number | undefined
  return {
    append(delta: string) {
      if (!text && !delta.trim()) return
      if (!text) {
        const messageMetadata =
          duration === undefined ? { thinkingElapsedMs: elapsed() } : { thinkingDurationMs: duration }
        writer.write({ type: 'message-metadata', messageMetadata })
      }
      text += delta
      writer.write({ type: 'data-thinking-summary', data: delta })
    },
    answer(delta: string) {
      if (duration !== undefined || !delta.trim()) return
      duration = elapsed()
      if (text) writer.write({ type: 'message-metadata', messageMetadata: { thinkingDurationMs: duration } })
    },
    metadata() {
      return text ? { thinkingDurationMs: duration ?? elapsed() } : {}
    },
    parts() {
      return text ? [{ type: 'data-thinking-summary' as const, data: text }] : []
    }
  }
}
