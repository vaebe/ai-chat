import 'server-only'
import {
  convertToModelMessages,
  createIdGenerator,
  extractReasoningMiddleware,
  isStepCount,
  smoothStream,
  streamText,
  toUIMessageStream,
  wrapLanguageModel,
  type LanguageModelMiddleware,
  type UIMessage,
  type UIMessageStreamWriter
} from 'ai'
import { gateway } from '@ai-sdk/gateway'
import { getReasoningEfforts } from '@/app/ai/reasoning'
import { HttpError } from '@/lib/http'
import { modelMessage } from './attachments.ts'
import { estimateMessageTokens, fitToolStep, historyWithin, maxAnswerTokens } from './context.ts'
import { estimateTokens } from '../knowledge/search/retrieval.ts'
import { isRateLimited, reserveUsage, settleUsage } from '../knowledge/server/usage.ts'
import type { ChatInput } from './request.ts'
import { completeTurn, checkActive, type Turn } from './turns.ts'
import { ordinaryTools } from '@/app/api/chat/tools/tool-manager'
import { ordinaryPrompt, type knowledgePrompt } from '@/app/api/chat/prompts'

function modelSettings(
  { model, reasoningEffort }: ChatInput,
  abortSignal: AbortSignal,
  guard?: LanguageModelMiddleware
) {
  const reasoning = extractReasoningMiddleware({ tagName: 'think' })
  return {
    model: wrapLanguageModel({ model: gateway(model), middleware: guard ? [reasoning, guard] : reasoning }),
    reasoning: reasoningEffort && getReasoningEfforts(model).includes(reasoningEffort) ? reasoningEffort : undefined,
    experimental_transform: smoothStream(),
    abortSignal,
    // SDK 默认错误日志可能包含请求体，错误转换成用户可读信息后再发送。
    onError: () => {}
  }
}

export async function* generateFromKnowledge(
  turn: Turn,
  input: ChatInput,
  context: ReturnType<typeof knowledgePrompt>,
  versions: string[],
  signal: AbortSignal,
  onUsage: (usage: { inputTokens?: number; outputTokens?: number }) => void
) {
  const key = { userId: turn.userId, operation: 'answer' as const, requestId: turn.turnId }
  await reserveUsage(key, context.estimatedInput + maxAnswerTokens)
  let actual: number | undefined
  let submitted = false
  let rejected = false
  try {
    signal.throwIfAborted()
    const result = streamText({
      ...modelSettings(input, signal, {
        // 等额度锁、组装消息期间资料可能已被删除。在 SDK 真正向网关发起请求前再查一次。
        async wrapStream({ doStream }) {
          await checkActive(turn, versions)
          signal.throwIfAborted()
          submitted = true
          try {
            return await doStream()
          } catch (error) {
            rejected = isRateLimited(error)
            throw error
          }
        }
      }),
      instructions: context.instructions,
      prompt: context.prompt,
      maxRetries: 0,
      maxOutputTokens: maxAnswerTokens
    })
    // textStream 会略过错误事件，后续的 totalUsage 异常也不再保留原始状态。
    for await (const part of result.stream) {
      if (part.type === 'error') throw part.error
      if (part.type === 'text-delta') yield part.text
    }
    const usage = await result.totalUsage
    actual = usage.totalTokens
    onUsage({ inputTokens: usage.inputTokens, outputTokens: usage.outputTokens })
    if ((await result.finishReason) !== 'stop') throw new HttpError(502, '回答未完成，请重新提问')
  } catch (error) {
    if (rejected) throw new HttpError(429, '回答模型繁忙，请稍后再试')
    throw error
  } finally {
    await settleUsage(key, actual, !submitted || rejected)
  }
}

export async function ordinaryChat(
  writer: UIMessageStreamWriter,
  input: ChatInput,
  turn: Turn,
  history: UIMessage[],
  current: UIMessage,
  inputLimit: number,
  signal: AbortSignal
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
  const stream = toUIMessageStream({
    stream: result.stream,
    tools,
    sendReasoning: true,
    sendSources: true,
    generateMessageId: createIdGenerator({ prefix: 'msg', size: 16 }),
    messageMetadata: ({ part }) => (part.type === 'start' ? start : undefined),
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
    if (chunk.value.type !== 'finish') writer.write(chunk.value)
  }
  if (!reply || reply.parts.every((p) => p.type === 'step-start')) throw new Error('empty reply')
  const finishReason = await result.finishReason
  const notices: string[] = []
  if (missingHistoryFile) notices.push('部分历史附件已不存在，本轮已省略。需要参考时请重新上传。')
  if (finishReason === 'length') notices.push('回答达到长度限制，内容未完成。')
  else if (finishReason === 'content-filter') notices.push('部分回答被过滤，内容未完成。')
  else if (finishReason !== 'stop') notices.push('回答提前结束，内容未完成。')
  const metadata = {
    ...start,
    turnStatus: 'completed' as const,
    finishReason,
    answerStatus: finishReason === 'stop' ? 'answered' : 'partial',
    ...(notices.length ? { notice: notices.join('') } : {}),
    endAt: Date.now()
  }
  const saved = (await completeTurn(turn, reply, metadata)).turnStatus === 'completed'
  if (!saved) throw new HttpError(503, '回复未保存，刷新后将丢失，请先复制需要的内容')
  writer.write({ type: 'finish', finishReason, messageMetadata: metadata })
}
