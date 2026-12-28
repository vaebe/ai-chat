import 'server-only'
import { createIdGenerator, type UIMessage, type UIMessageStreamWriter } from 'ai'
import { HttpError } from '@/lib/http'
import { searchKnowledge } from '../knowledge/search/query.ts'
import { getAiMessages } from './conversations.ts'
import { estimateMessageTokens, inputBudget } from './context.ts'
import { modelContextWindow } from './model-catalog.ts'
import { answerTurn } from './answer.ts'
import { generateFromKnowledge, ordinaryChat } from './generation.ts'
import { searchPublic } from '@/app/api/chat/tools/keenable'
import { modelMessage } from './attachments.ts'
import { ChatRequestSchema, validateQuestion } from './request.ts'
import { checkActive, claimTurn, completeTurn, failRecordedTurn, fingerprint, type Turn } from './turns.ts'

const messageId = createIdGenerator({ prefix: 'msg', size: 16 })

async function loadChatHistory(id: string) {
  const { code, data } = await getAiMessages(id)
  if (code === 404) throw new HttpError(404, '对话不存在或已删除')
  if (code !== 0 || !data) throw new HttpError(503, '加载聊天历史失败')
  const { messages, baseIds, bases, knowledgeMode, scopeRevision, needsReselection } = data
  const history = messages.map((item) => ({
    id: item.id,
    role: item.role,
    metadata: JSON.parse(item.metadata ?? '{}'),
    parts: JSON.parse(item.parts)
  })) as UIMessage[]
  return { history, scope: { baseIds, bases, knowledgeMode, scopeRevision, needsReselection } }
}

// 浏览器断开时继续消费 SSE。只有服务端记录的主动停止、删除或超时才中止模型调用。
function watchTurn(turn: Turn) {
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(270000)])
  let pending = false
  let versions: string[] = []
  const timer = setInterval(async () => {
    if (pending || signal.aborted) return
    pending = true
    try {
      await checkActive(turn, versions)
    } catch {
      controller.abort()
    } finally {
      pending = false
    }
  }, 2000)
  return {
    signal,
    track(ids: string[]) {
      versions = ids
    },
    close: () => clearInterval(timer)
  }
}

// 先完成校验和轮次登记，再交给路由开始流式响应，保证冲突仍能返回 HTTP 409。
export async function prepareChat(userId: string, body: unknown) {
  const input = ChatRequestSchema.parse(body)
  const { id, message, model } = input
  const { history, scope } = await loadChatHistory(id)
  const question = validateQuestion(input, scope)
  const budget = inputBudget(model, message.parts, await modelContextWindow(model))
  if (message.parts.some((part) => part.type === 'file') && estimateMessageTokens(message.parts) > budget)
    throw new HttpError(400, '本轮内容超出模型上下文，请减少附件或缩小提问范围')
  // 校验原件成功后才保存消息。包含字节的副本仅用于本次模型调用。
  const current = await modelMessage(userId, id, message)
  const turn = { id, userId, turnId: message.id, scope }
  const digest = fingerprint({
    message,
    model,
    scopeRevision: scope.scopeRevision,
    reasoningEffort: input.reasoningEffort,
    publicQuery: input.publicQuery,
    userTools: input.userTools
  })
  const previous = await claimTurn(turn, message, digest)
  if (previous) {
    const states = {
      completed: '本轮已完成',
      processing: '本轮正在处理',
      cancelled: '本轮已取消',
      failed: '本轮已失败'
    }
    throw new HttpError(409, states[previous] + '，请刷新会话')
  }

  return async ({ writer }: { writer: UIMessageStreamWriter }) => {
    const monitor = watchTurn(turn)
    try {
      await answerTurn(
        writer,
        { turn, model, budget, history, question, publicQuery: input.publicQuery, messageId: messageId() },
        {
          ordinary: () => ordinaryChat(writer, input, turn, history, current, budget, monitor.signal),
          signal: monitor.signal,
          search: searchKnowledge,
          check: checkActive,
          save: completeTurn,
          searchWeb: (query) => searchPublic(query, AbortSignal.any([monitor.signal, AbortSignal.timeout(12000)])),
          generate: (context, onUsage, versions) => {
            monitor.track(versions)
            return generateFromKnowledge(turn, input, context, versions, monitor.signal, onUsage)
          }
        }
      )
    } catch (error) {
      await failRecordedTurn(turn).catch(() => undefined)
      writer.write({
        type: 'error',
        errorText: error instanceof HttpError ? error.message : '生成回复失败，未能确认保存，请重试'
      })
    } finally {
      monitor.close()
    }
  }
}
