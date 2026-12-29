import { gatewayModelCapabilities } from '@ai-sdk/gateway'
import { openaiModelCapabilities } from '@ai-sdk/openai'
import { z } from 'zod'

export const reasoningEffortSchema = z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>

export function getReasoningEfforts(modelId: string): ReasoningEffort[] {
  const language = gatewayModelCapabilities(modelId)?.endpoints.language
  if (!language?.capabilities.reasoning) return []

  if (modelId.startsWith('deepseek/deepseek-v4')) return ['none', 'low', 'high', 'max']

  if (modelId.startsWith('openai/')) {
    const name = modelId.slice('openai/'.length).replace(/-(fast|batch)$/, '')
    const efforts = openaiModelCapabilities(name)?.endpoints.responses?.capabilities.reasoning.efforts
    if (efforts) return reasoningEffortSchema.options.filter((effort) => efforts.includes(effort))
  }

  // 网关只标明支持推理时，使用 AI SDK 的通用档位，由供应商映射到可用强度。
  return ['low', 'medium', 'high', 'max']
}
