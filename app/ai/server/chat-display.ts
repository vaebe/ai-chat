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

// 同一条回答可能有多个文本块。只暂存可能是标签开头的几个字符，其余正文立即返回。
export function assistantText() {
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

// 模型续聊可能需要签名等字段。只在发给浏览器的副本上移除。
export function withoutProviderMetadata<T extends UIMessage['parts'][number] | UIMessageChunk>(part: T) {
  const copy = { ...part }
  if ('providerMetadata' in copy) delete copy.providerMetadata
  if ('toolMetadata' in copy) delete copy.toolMetadata
  if ('callProviderMetadata' in copy) delete copy.callProviderMetadata
  if ('resultProviderMetadata' in copy) delete copy.resultProviderMetadata
  if ('citations' in copy && copy.citations) {
    copy.citations = copy.citations.map((citation) => {
      const source = { ...citation.source }
      delete source.providerMetadata
      return { ...citation, source }
    })
  }
  return copy
}

export function pickDisplayMetadata(metadata: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(metadata).filter(([name]) => displayFields.has(name)))
}

export function displayMessage(message: AiMessage) {
  const parts = JSON.parse(message.parts) as UIMessage['parts']
  const text = assistantText()
  const last = parts.findLast((part) => part.type === 'text')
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
        const { citations } = withoutProviderMetadata(part)
        return { type: 'text', text: text.write(part.text) + (part === last ? text.tail : ''), citations }
      }
      return withoutProviderMetadata(part)
    })
  const metadata = pickDisplayMetadata(JSON.parse(message.metadata ?? '{}') ?? {})
  return { ...message, parts: JSON.stringify(visible), metadata: JSON.stringify(metadata) }
}
