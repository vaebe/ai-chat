import 'server-only'
import type { UIMessage, ModelMessage } from 'ai'
import type { CompletedTurn } from './conversations/rules.ts'
import { HttpError } from '@/lib/http'
import { estimateTokens } from '@/app/api/_shared/token-budget'
import { attachmentReference, maxAttachments } from '@/app/ai/message-parts'

export const maxAnswerTokens = 4096
export function inputBudget(model: string, parts?: UIMessage['parts'], contextWindow?: number) {
  if (contextWindow !== undefined) return Math.max(0, contextWindow - maxAnswerTokens)
  const budget = 16384 - maxAnswerTokens
  // 目录不可用时，两个已核对的长上下文模型只为本轮附件多留空间，避免 20 张图片还没交给模型就被默认窗口拦截。
  if (model !== 'deepseek/deepseek-v4.1-flash-1214' && model !== 'google/gemini-2.5-flash-lite') return budget
  const files = parts?.filter((part) => part.type === 'file')
  return files?.length ? budget + Math.min(estimateMessageTokens(files), maxAttachments * 4096) : budget
}

type MessagePart = UIMessage['parts'][number] | Extract<ModelMessage['content'], unknown[]>[number]

// 预算按模型窗口计算。图片、音视频和 PDF 先按介质预留空间，不能按传输用的 Base64 字符数计费。
// 普通文本附件按 UTF-8 原件大小估算。UI 消息和 AI SDK 的文件结构不同，沿用同一组估算值。
export function estimateMessageTokens(items: UIMessage['parts'] | ModelMessage[]) {
  let media = 0
  function withoutPayload(part: MessagePart) {
    if (part.type !== 'file' && part.type !== 'image') return part
    const type = part.mediaType ?? 'image'
    if (type.startsWith('image')) media += 1024
    else if (type.startsWith('video')) media += 4096
    else if (part.type === 'file' && (type.startsWith('text') || type === 'application/json')) {
      const data = 'url' in part ? part.url : part.data
      const url = typeof data === 'string' ? data : 'type' in data && data.type === 'url' ? String(data.url) : ''
      const size = url.startsWith('data:')
        ? Buffer.byteLength(url.slice(url.indexOf(',') + 1), 'base64')
        : attachmentReference(url)?.size
      media += size === undefined ? 2048 : Math.ceil(size / 3)
    } else media += 2048
    return { type: part.type, mediaType: type }
  }
  const content = items.map((item) => {
    if (!('role' in item)) return withoutPayload(item)
    if ((item.role === 'user' || item.role === 'assistant') && Array.isArray(item.content))
      return { ...item, content: item.content.map(withoutPayload) }
    return item
  })
  return estimateTokens(JSON.stringify(content)) + media
}

// 只裁剪发给模型的副本。每一轮包括工具调用和返回，一起保留或一起丢弃。
export function historyWithin(history: CompletedTurn[], budget: number) {
  const kept: UIMessage[] = []
  for (let i = history.length - 1; i >= 0; i--) {
    const { user, assistant } = history[i]
    const parts = assistant.parts.map((part) => {
      if (!('output' in part) || part.state !== 'output-available') return part
      const serialized = JSON.stringify(part.output)
      if (!serialized || serialized.length <= 6000) return part
      return { ...part, output: serialized.slice(0, 6000) + '…（历史工具结果已截短）' }
    })
    const replyCost = estimateMessageTokens(parts) + 24
    let question = user
    let cost = estimateMessageTokens(user.parts) + replyCost
    if (cost > budget && user.parts.some((p) => p.type === 'file')) {
      question = {
        ...user,
        parts: [
          ...user.parts.filter((p) => p.type !== 'file'),
          { type: 'text', text: '（历史附件超出上下文，已省略）' }
        ]
      }
      cost = estimateMessageTokens(question.parts) + replyCost
    }
    if (cost > budget) break
    budget -= cost
    kept.unshift(question, { ...assistant, parts })
  }
  return kept
}

// 摘要按轮次一行，纯附件且没有有效标题时为空。只依赖真正送进模型的那些行。
export function summaryWithin(earlier: CompletedTurn[], summary: string, budget: number) {
  const lines = summary.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const text = lines.slice(i).join('\n').trim()
    if (!text) return
    const message: ModelMessage = { role: 'user', content: '较早的问题和参考资料标题，仅作背景：\n' + text }
    const tokens = estimateMessageTokens([message])
    if (tokens <= budget) {
      const covered = earlier.filter((_, index) => index >= i && lines[index])
      return { message, tokens, covered }
    }
  }
}

type CountDocuments = (passages: { ref: string }[]) => number

function shortenOutputs(messages: ModelMessage[], limit: number, countDocuments?: CountDocuments): ModelMessage[] {
  return messages.map((message) => {
    if (message.role !== 'tool') return message
    return {
      ...message,
      content: message.content.map((part) => {
        if (part.type !== 'tool-result') return part
        const value = part.output.type === 'text' ? part.output.value : JSON.stringify(part.output)
        if (value.length <= limit) return part
        if (
          part.output.type === 'text' &&
          value.startsWith('{') &&
          ['search_knowledge', 'web_search', 'web_fetch'].includes(part.toolName)
        ) {
          // 只处理本站工具序列化的 JSON。超出预算时整条移除，仍让模型知道查询状态和未完整返回的原因。
          const result = JSON.parse(value)
          const entries = result.passages ?? result.results
          if (!Array.isArray(entries) || !entries.length) return part
          result.truncated = true
          while (entries.length && JSON.stringify(result).length > limit) entries.pop()
          if (part.toolName === 'search_knowledge' && result.matchedDocuments !== undefined) {
            result.matchedDocuments = entries.length ? countDocuments?.(entries) : 0
          }
          return { ...part, output: { type: 'text' as const, value: JSON.stringify(result) } }
        }
        const prefix = value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')
        return { ...part, output: { type: 'text' as const, value: prefix + '…（工具结果已截短）' } }
      })
    }
  })
}

// 优先整轮移除旧问答。本轮的多份结果共用剩余空间，调用和结果始终配对。
export function fitToolStep(messages: ModelMessage[], budget: number, countDocuments?: CountDocuments) {
  let kept = messages
  for (;;) {
    if (estimateMessageTokens(kept) <= budget) return kept
    const next = kept.findIndex((m, i) => i > 0 && m.role === 'user')
    if (next < 0) break
    kept = kept.slice(next)
  }
  // 中英文和 JSON 转义的开销不同，按整轮估算结果寻找能保留的最大截取长度。
  let best = shortenOutputs(kept, 0, countDocuments)
  if (estimateMessageTokens(best) > budget) throw new HttpError(400, '本轮内容超出模型上下文，请减少附件或缩小提问范围')
  let low = 1
  let high = budget * 3
  while (low <= high) {
    const limit = Math.floor((low + high) / 2)
    const next = shortenOutputs(kept, limit, countDocuments)
    if (estimateMessageTokens(next) <= budget) {
      best = next
      low = limit + 1
    } else high = limit - 1
  }
  return best
}
