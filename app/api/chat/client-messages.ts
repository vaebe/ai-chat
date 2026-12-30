import 'server-only'
import { isToolUIPart, type UIMessage, type UIMessageChunk } from 'ai'
import type { ClientMessage } from '@/app/ai/context/chat-state'
import type { AiMessage } from '@/app/ai/conversation'

const displayFields = new Set([
  'turnId',
  'turnStatus',
  'scopeRevision',
  'baseId',
  'answerStatus',
  'finishReason',
  'notice',
  'citations',
  'webSources',
  'retrieval',
  'usageDetails',
  'model',
  'availableTools',
  'createdAt',
  'endAt',
  'thinkingDurationMs'
])

export function pickDisplayMetadata(metadata: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(metadata).filter(([name]) => displayFields.has(name)))
}

// 模型续聊可能需要签名等字段。只在发给浏览器的副本上移除。
export function withoutProviderMetadata<T extends UIMessage['parts'][number] | UIMessageChunk>(part: T) {
  const copy = { ...part }
  if ('providerMetadata' in copy) delete copy.providerMetadata
  if ('toolMetadata' in copy) delete copy.toolMetadata
  if ('callProviderMetadata' in copy) delete copy.callProviderMetadata
  if ('resultProviderMetadata' in copy) delete copy.resultProviderMetadata
  // 只使用保存成功后下发的已核实引用，跳过供应商随文本附带的来源。
  if ('citations' in copy) delete copy.citations
  return copy
}

export function toClientMessage(message: AiMessage): ClientMessage {
  const parts = JSON.parse(message.parts) as UIMessage['parts']
  const visible = parts
    .filter(
      (part) =>
        ['text', 'file', 'step-start'].includes(part.type) ||
        isToolUIPart(part) ||
        (part.type === 'data-thinking-summary' && typeof part.data === 'string' && part.data.trim())
    )
    .map(withoutProviderMetadata)
  return {
    id: message.id,
    role: message.role as UIMessage['role'],
    createdAt: message.createdAt.toISOString(),
    parts: visible,
    metadata: pickDisplayMetadata(JSON.parse(message.metadata ?? '{}') ?? {})
  }
}
