import { requireUserId } from '@/lib/auth'
import {
  consumeStream,
  createUIMessageStream,
  createUIMessageStreamResponse,
  type UIMessageStreamWriterWithOutcome
} from 'ai'
import { ZodError } from 'zod'
import { HttpError, readJson, requireSameOrigin } from '@/lib/http'
import { readConversation } from '@/app/api/chat/conversations'
import { getModelContextWindow } from '@/app/api/chat/model-catalog'
import { loadMessageAttachments } from './attachments.ts'
import { checkActive, startTurn, saveTurnReply, failRecordedTurn, fingerprint, type Turn } from './turns.ts'
import { pickDisplayMetadata } from '@/app/api/chat/client-messages'
import { checkRevision } from '@/app/api/_shared/conversation-knowledge'
import { ChatRequestSchema } from './request.ts'
import { estimateMessageTokens, inputBudget } from './context.ts'
import { estimateTokens } from '@/app/api/_shared/token-budget'
import { prepareHistory } from './history.ts'
import { getChatTools } from './tools/index.ts'
import { chatPrompt } from './prompts.ts'
import { chat } from './chat.ts'
import { createTurnSources } from './tools/sources.ts'

export const maxDuration = 300

// 浏览器断开时继续消费 SSE。只有服务端记录的主动停止、删除或超时才中止模型调用。
function watchTurn(turn: Turn) {
  const controller = new AbortController()
  const { signal } = controller
  const timeout = setTimeout(() => controller.abort(), 270000)
  let pending = false
  const sources = createTurnSources()
  const timer = setInterval(async () => {
    if (pending || signal.aborted) return
    pending = true
    try {
      await checkActive(turn, sources.versionIds)
    } catch (error) {
      controller.abort(error)
    } finally {
      pending = false
    }
  }, 2000)
  return {
    controller,
    sources,
    close() {
      clearInterval(timer)
      clearTimeout(timeout)
    }
  }
}

export async function POST(request: Request) {
  try {
    const userId = await requireUserId()
    requireSameOrigin(request)
    const input = ChatRequestSchema.parse(await readJson(request))
    const { id, message, model } = input
    const { conversation, scope } = await readConversation(userId, id).catch((error) => {
      if (error instanceof HttpError) throw error
      throw new HttpError(503, '加载聊天历史失败')
    })
    checkRevision(scope, input.scopeRevision)
    const inputLimit = inputBudget(model, message.parts, await getModelContextWindow(model))
    if (estimateMessageTokens(message.parts) > inputLimit)
      throw new HttpError(400, '本轮内容超出模型上下文，请减少附件或缩小提问范围')
    // 校验原件成功后才保存消息。包含字节的副本仅用于本次模型调用。
    const { message: current } = await loadMessageAttachments(userId, id, message, 'current')
    const turn: Turn = { id, userId, turnId: message.id, scope, historyDependencies: [] }
    const previous = await startTurn(turn, message, fingerprint(input))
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
          const tools = getChatTools(turn, !!input.userTools?.enableWebSearch, monitor.sources, monitor.controller)
          const instructions = chatPrompt(input.date, input.timestamp, tools)
          const overhead = { system: estimateTokens(instructions), tools: Object.keys(tools).length * 200 }
          const budget = inputLimit - overhead.system - overhead.tools
          const context = await prepareHistory(conversation.messages, turn, current, budget, monitor.controller.signal)
          turn.historyDependencies = context.dependencies

          const answer = await chat({ writer, input, turn, context, tools, instructions, overhead, budget, ...monitor })
          monitor.controller.signal.throwIfAborted()
          await saveTurnReply(turn, answer)
          const visible = pickDisplayMetadata(answer.displayMetadata)
          writer.write({ type: 'finish', finishReason: answer.finishReason, messageMetadata: visible })
        } catch (error) {
          const cause = monitor.controller.signal.reason ?? error
          await failRecordedTurn(turn).catch(() => undefined)
          writer.write({
            type: 'error',
            errorText: cause instanceof HttpError ? cause.message : '生成回复失败，未能确认保存，请重试'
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
