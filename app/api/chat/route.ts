import { auth } from '@clerk/nextjs/server'
import {
  consumeStream,
  createUIMessageStream,
  createUIMessageStreamResponse,
  type UIMessage,
  type UIMessageStreamWriterWithOutcome
} from 'ai'
import { ZodError } from 'zod'
import { HttpError } from '@/lib/http'
import { readConversation } from '@/app/ai/server/conversations'
import { modelContextWindow } from '@/app/ai/server/model-catalog'
import { modelMessage } from '@/app/ai/server/attachments'
import { checkActive, claimTurn, completeTurn, failRecordedTurn, fingerprint, type Turn } from '@/app/ai/server/turns'
import { ChatRequestSchema, validateQuestion } from './request.ts'
import { estimateMessageTokens, inputBudget } from './context.ts'
import { ordinaryChat } from './ordinary.ts'
import { knowledgeChat } from './knowledge.ts'

export const maxDuration = 300

async function loadChatHistory(userId: string, id: string) {
  const { conversation, scope } = await readConversation(userId, id).catch((error) => {
    if (error instanceof HttpError) throw error
    throw new HttpError(503, '加载聊天历史失败')
  })
  type HistoryPart = UIMessage['parts'][number]
  const history = conversation.messages.map<UIMessage>((item) => ({
    id: item.id,
    role: item.role as UIMessage['role'],
    metadata: JSON.parse(item.metadata ?? '{}'),
    parts: (JSON.parse(item.parts) as HistoryPart[]).filter(
      (part: HistoryPart) => part.type !== 'data-thinking-summary'
    )
  }))
  return { history, scope }
}

// 浏览器断开时继续消费 SSE。只有服务端记录的主动停止、删除或超时才中止模型调用。
function watchTurn(turn: Turn) {
  const controller = new AbortController()
  const { signal } = controller
  const timeout = setTimeout(() => controller.abort(), 270000)
  let pending = false
  let versions: string[] = []
  const timer = setInterval(async () => {
    if (pending || signal.aborted) return
    pending = true
    try {
      await checkActive(turn, versions)
    } catch (error) {
      controller.abort(error)
    } finally {
      pending = false
    }
  }, 2000)
  return {
    signal,
    track(ids: string[]) {
      versions = ids
    },
    close() {
      clearInterval(timer)
      clearTimeout(timeout)
    }
  }
}

export async function POST(request: Request) {
  const { userId } = await auth()
  if (!userId) return new Response('请先登录', { status: 401 })
  try {
    const input = ChatRequestSchema.parse(await request.json())
    const { id, message, model } = input
    const { history, scope } = await loadChatHistory(userId, id)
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

    const stream = createUIMessageStream({
      async execute({ writer }: { writer: UIMessageStreamWriterWithOutcome }) {
        const monitor = watchTurn(turn)
        try {
          const chat = { writer, input, turn, history, budget, signal: monitor.signal }
          const answer =
            scope.knowledgeMode === 'off'
              ? await ordinaryChat(chat, current)
              : await knowledgeChat(chat, question, monitor.track)
          monitor.signal.throwIfAborted()
          const saved = await completeTurn(
            { ...turn, dependencies: answer.dependencies },
            answer.reply,
            answer.metadata
          ).catch(() => {
            throw new HttpError(503, '回复未保存，刷新后将丢失，请先复制需要的内容')
          })
          if (!saved.written) {
            if (saved.turnStatus === 'cancelled') throw new HttpError(409, '本轮已停止')
            throw new HttpError(
              409,
              saved.turnStatus === 'failed' ? '资料已失效，回复未保存' : '本轮已结束，当前回复未保存'
            )
          }
          writer.write({ type: 'finish', finishReason: answer.finishReason, messageMetadata: answer.displayMetadata })
        } catch (error) {
          await failRecordedTurn(turn).catch(() => undefined)
          writer.write({
            type: 'error',
            errorText: error instanceof HttpError ? error.message : '生成回复失败，未能确认保存，请重试'
          })
        } finally {
          monitor.close()
        }
      },
      onError: () => '处理消息失败，请重试'
    })
    return createUIMessageStreamResponse({ stream, consumeSseStream: consumeStream })
  } catch (error) {
    if (error instanceof HttpError) return new Response(error.message, { status: error.status })
    if (error instanceof ZodError || error instanceof SyntaxError)
      return new Response('请检查问题、附件和模型设置', { status: 400 })
    return new Response('处理聊天请求失败，请重试', { status: 500 })
  }
}
