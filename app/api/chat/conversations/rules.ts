import { getToolName, isToolUIPart, type UIMessage } from 'ai'
import { HttpError } from '@/lib/http'
import { stripCitationNumbers } from '@/app/ai/knowledge/citation-text'
import { answerStart, answerText } from '@/app/ai/message-parts'
import type { AiMessage, ConversationListItem } from '@/app/ai/conversation'
import type { CitationRef } from '@/app/api/knowledge/versions'
import type { TurnMeta } from '@/app/api/chat/turns'

export const conversationPageSize = 10
export const titleRetry = { maxRetries: 2, maxTotalWaitMs: 21_000 }

export function conversationId(id: string) {
  if (!id.trim() || id.length > 128) throw new HttpError(400, '对话参数错误')
  return id
}

export function conversationPage(rows: ConversationListItem[]) {
  return { list: rows.slice(0, conversationPageSize), hasMore: rows.length > conversationPageSize }
}

type StoredMessage = Pick<AiMessage, 'id' | 'role' | 'parts' | 'metadata'>

export function firstTurnTitle([question, reply]: StoredMessage[]) {
  if (question?.role !== 'user') return null
  const parts = JSON.parse(question.parts) as UIMessage['parts']
  // 只看首轮记录。之后即使取消选库，也不能把当时的资料交给标题模型。
  const ask: TurnMeta | null = question.metadata && JSON.parse(question.metadata)
  if (ask?.turnStatus === 'processing') return null
  const answer: TurnMeta | null = reply?.metadata && JSON.parse(reply.metadata)
  if (
    reply?.role === 'assistant' &&
    ask?.turnId === question.id &&
    answer?.turnId === question.id &&
    ask.baseId === null &&
    answer.baseId === null &&
    ask.turnStatus === 'completed' &&
    answer.turnStatus === 'completed' &&
    answer.answerStatus === 'answered'
  ) {
    const dialogue = { question: answerText(parts), answer: answerText(JSON.parse(reply.parts)) }
    return { prompt: `根据以下对话提炼简明标题（不超过18个字）和描述（不超过50字）：${JSON.stringify(dialogue)}` }
  }
  const first = parts.find((part) => part.type === 'text')
  return {
    name: Array.from(first?.text.trim() || '知识库问答')
      .slice(0, 18)
      .join(''),
    desc: ''
  }
}

type ReplyMetadata = TurnMeta & {
  citations?: (CitationRef & { order: number })[]
  webSources?: { order: number }[]
}

export type CompletedTurn = {
  user: UIMessage
  assistant: UIMessage
  meta: ReplyMetadata
}

// 会话中的两次请求可能交错，只有用户消息和最终回复都已完成时才能续聊。
export function completedTurns(messages: StoredMessage[]) {
  const questions = new Map<string, StoredMessage>()
  const pairs: CompletedTurn[] = []
  for (const row of messages) {
    const meta: ReplyMetadata | null = row.metadata && JSON.parse(row.metadata)
    if (!meta?.turnId || meta.turnStatus !== 'completed') continue
    if (row.role === 'user' && meta.turnId === row.id) questions.set(row.id, row)
    if (row.role !== 'assistant' || meta.answerStatus !== 'answered') continue
    const question = questions.get(meta.turnId)
    if (!question) continue
    questions.delete(meta.turnId)
    pairs.push({
      user: { id: question.id, role: 'user', parts: JSON.parse(question.parts) },
      assistant: { id: row.id, role: 'assistant', parts: replyParts(JSON.parse(row.parts), meta) },
      meta
    })
  }
  return pairs
}

// UI 工具片段同时包含调用和结果。查库工具整项移除，其他工具按步骤保留，正文只取最后一步。
function replyParts(parts: UIMessage['parts'], meta: ReplyMetadata) {
  const start = answerStart(parts)
  const last = parts.findLastIndex((part) => part.type === 'text')
  const strip = stripCitationNumbers(meta.citations, meta.webSources)
  const kept: UIMessage['parts'] = []
  for (const [index, part] of parts.entries()) {
    if (part.type === 'step-start') kept.push({ type: 'step-start' })
    else if (isToolUIPart(part)) {
      if (getToolName(part) !== 'search_knowledge') kept.push(part)
    } else if (part.type === 'text' && index >= start) {
      kept.push({ ...part, text: strip(part.text, index === last) })
    } else if (part.type === 'reasoning' && part.providerMetadata) kept.push(part)
  }
  return kept
}

export function topicSummary(earlier: CompletedTurn[], titles: ReadonlyMap<CitationRef, string>) {
  return earlier
    .map(({ user, meta }) => {
      const question = user.parts
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 90)
      const names = new Set((meta.citations ?? []).flatMap((ref) => titles.get(ref) ?? []))
      return [question, ...[...names].slice(0, 3).map((name) => name.slice(0, 40))].filter(Boolean).join(' · ')
    })
    .join('\n')
}
