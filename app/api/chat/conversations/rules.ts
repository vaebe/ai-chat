import type { UIMessage } from 'ai'
import type { AiMessage, ConversationListItem } from '@/app/ai/conversation'
import type { TurnMeta } from '@/app/api/chat/turns'

export const conversationPageSize = 10

export function conversationPage(rows: ConversationListItem[]) {
  return { list: rows.slice(0, conversationPageSize), hasMore: rows.length > conversationPageSize }
}

type TitleMessage = Pick<AiMessage, 'id' | 'role' | 'parts' | 'metadata'>

export function firstTurnTitle([question, reply]: TitleMessage[]) {
  if (question?.role !== 'user') return null
  const parts = JSON.parse(question.parts) as UIMessage['parts']
  // 只看首轮记录。之后即使取消选库，也不能把当时的资料交给标题模型。
  const ask: TurnMeta | null = question.metadata && JSON.parse(question.metadata)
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
    const text = (items: UIMessage['parts']) =>
      items
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join(',')
    const dialogue = { question: text(parts), answer: text(JSON.parse(reply.parts)) }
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
