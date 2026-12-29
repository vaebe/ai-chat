import 'server-only'
import {
  convertToModelMessages,
  createIdGenerator,
  isStepCount,
  streamText,
  toUIMessageStream,
  type UIMessage
} from 'ai'
import { HttpError } from '@/lib/http'
import { modelMessage } from '@/app/ai/server/attachments'
import { withoutProviderMetadata } from '@/app/ai/server/chat-display'
import { estimateTokens } from '@/app/ai/token-budget'
import { checkActive } from '@/app/ai/server/turns'
import { estimateMessageTokens, fitToolStep, historyWithin } from './context.ts'
import { modelSettings, type ChatContext } from './model.ts'
import { ordinaryTools } from './tools/tool-manager.ts'
import { ordinaryPrompt } from './prompts.ts'
import { summaryDelta, thinkingSummary } from './thinking-summary.ts'

export async function ordinaryChat(
  { writer, input, turn, history, budget: inputLimit, signal }: ChatContext,
  current: UIMessage
) {
  const { tools, toolsDescription } = ordinaryTools(input.userTools?.enableWebSearch)
  const instructions = ordinaryPrompt(input.date, input.timestamp, toolsDescription)
  const availableTools = Object.keys(tools)
  const budget = inputLimit - estimateTokens(instructions) - availableTools.length * 200
  const previous = historyWithin(history, turn.scope, budget - estimateMessageTokens(input.message.parts))
  // 先按上下文预算筛选历史，避免为已省略的附件下载原件。
  const restored: UIMessage[] = []
  let missingHistoryFile = false
  for (const item of previous) {
    signal.throwIfAborted()
    restored.push(
      await modelMessage(turn.userId, turn.id, item, true, () => {
        missingHistoryFile = true
      })
    )
  }
  const messages = fitToolStep(await convertToModelMessages([...restored, current]), budget)
  const result = streamText({
    ...modelSettings(input, signal, {
      async wrapStream({ doStream }) {
        await checkActive(turn, [])
        signal.throwIfAborted()
        return doStream()
      }
    }),
    instructions,
    messages,
    tools,
    toolChoice: 'auto',
    stopWhen: isStepCount(10),
    prepareStep: ({ messages }) => ({ messages: fitToolStep(messages, budget) })
  })
  const start = {
    createdAt: Date.now(),
    model: input.model,
    availableTools,
    turnId: turn.turnId,
    knowledgeMode: turn.scope.knowledgeMode,
    scopeRevision: turn.scope.scopeRevision
  }
  let reply: UIMessage | undefined
  const summary = thinkingSummary(writer)
  const stream = toUIMessageStream({
    stream: result.stream,
    tools,
    sendReasoning: false,
    sendSources: true,
    generateMessageId: createIdGenerator({ prefix: 'msg', size: 16 }),
    messageMetadata: ({ part }) => {
      if (part.type === 'start') return start
      // 让摘要和正文经过同一条流，保留它们的到达顺序。
      if (part.type === 'raw') {
        const delta = summaryDelta(input.model, part.rawValue)
        if (delta) return { delta }
      }
    },
    onEnd: ({ responseMessage, outcome }) => {
      if (outcome.status === 'completed') reply = responseMessage
    },
    onError: (error) => (error instanceof HttpError ? error.message : '生成回复失败，请重试')
  })
  const reader = stream.getReader()
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    if (chunk.value.type === 'error') throw new HttpError(502, chunk.value.errorText)
    if (chunk.value.type === 'abort') throw new Error('stream failed')
    if (chunk.value.type === 'message-metadata') {
      summary.append((chunk.value.messageMetadata as { delta: string }).delta)
      continue
    }
    if (chunk.value.type === 'finish' || chunk.value.type === 'custom') continue
    if (chunk.value.type === 'text-delta') summary.answer(chunk.value.delta)
    writer.write(withoutProviderMetadata(chunk.value))
  }
  const finishReason = await result.finishReason
  // 模型可能在返回首段文字前就触发长度限制或内容过滤，仍需保存原因供回放。
  const limited = finishReason === 'length' || finishReason === 'content-filter'
  if (!reply || (!limited && reply.parts.every((p) => p.type === 'step-start'))) throw new Error('empty reply')
  reply.parts.unshift(...summary.parts())
  const notices: string[] = []
  if (missingHistoryFile) notices.push('部分历史附件已不存在，本轮已省略。需要参考时请重新上传。')
  if (finishReason === 'length') notices.push('回答达到长度限制，内容未完成。')
  else if (finishReason === 'content-filter') notices.push('部分回答被过滤，内容未完成。')
  else if (finishReason !== 'stop') notices.push('回答提前结束，内容未完成。')
  const metadata = {
    ...start,
    ...summary.metadata(),
    turnStatus: 'completed' as const,
    finishReason,
    answerStatus: finishReason === 'stop' ? 'answered' : 'partial',
    ...(notices.length ? { notice: notices.join('') } : {}),
    endAt: Date.now()
  }
  return { reply, metadata, displayMetadata: metadata, dependencies: [], finishReason }
}
