import 'server-only'
import { isToolUIPart, type UIMessage, type UIMessageChunk } from 'ai'
import type { AiMessage } from '@/app/ai/conversation'

const displayFields = new Set([
  'turnId',
  'turnStatus',
  'scopeRevision',
  'knowledgeMode',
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

// 模型续聊可能需要签名等字段。只在发给浏览器的副本上移除。
export function withoutProviderMetadata<T extends UIMessage['parts'][number] | UIMessageChunk>(part: T) {
  const copy = { ...part }
  if ('providerMetadata' in copy) delete copy.providerMetadata
  if ('toolMetadata' in copy) delete copy.toolMetadata
  if ('callProviderMetadata' in copy) delete copy.callProviderMetadata
  if ('resultProviderMetadata' in copy) delete copy.resultProviderMetadata
  return copy
}

export function displayMessage(message: AiMessage) {
  const parts = JSON.parse(message.parts) as UIMessage['parts']
  const visible = parts
    .filter(
      (part) =>
        ['text', 'file', 'source-url', 'source-document', 'step-start'].includes(part.type) ||
        isToolUIPart(part) ||
        (part.type === 'data-thinking-summary' && typeof part.data === 'string' && part.data.trim())
    )
    .map((part) => {
      if (part.type === 'text' && message.role === 'assistant') {
        // 旧消息有可能把推理直接存进正文。
        return { type: 'text', text: part.text.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '') }
      }
      return withoutProviderMetadata(part)
    })
  const fields = Object.entries(JSON.parse(message.metadata ?? '{}') ?? {})
  const metadata = Object.fromEntries(fields.filter(([name]) => displayFields.has(name)))
  return { ...message, parts: JSON.stringify(visible), metadata: JSON.stringify(metadata) }
}
