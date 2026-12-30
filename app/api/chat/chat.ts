import 'server-only'
import {
  createIdGenerator,
  isStepCount,
  streamText,
  toUIMessageStream,
  type FinishReason,
  type LanguageModelUsage,
  type TextStreamPart,
  type ToolSet,
  type UIMessage,
  type UIMessageStreamWriter
} from 'ai'
import { HttpError } from '@/lib/http'
import { citationStream } from '@/app/ai/knowledge/citation-text'
import { citationIds, storedReport } from '@/app/api/knowledge/citations'
import { createTurnRetryBudget, isRateLimited, withRateLimitRetry } from '@/lib/rate-limit'
import { reserveUsage, settleUsage } from '@/app/api/_shared/usage'
import { withoutProviderMetadata } from './client-messages.ts'
import { checkActive } from './turns.ts'
import { estimateMessageTokens, fitToolStep, maxAnswerTokens } from './context.ts'
import { answerUsage, modelSettings, type ChatContext } from './model.ts'
import { summaryDelta, thinkingSummary } from './thinking-summary.ts'

const maxSteps = 10

export async function chat({
  writer,
  input,
  turn,
  context,
  tools,
  instructions,
  overhead,
  budget,
  controller,
  sources
}: ChatContext) {
  const { signal } = controller
  const { messages, missingHistoryFile, questionTokens, summaryTokens, inputTokens } = context
  const start = {
    createdAt: Date.now(),
    model: input.model,
    availableTools: Object.keys(tools),
    turnId: turn.turnId,
    baseId: turn.scope.baseId,
    scopeRevision: turn.scope.scopeRevision
  }

  const key = { userId: turn.userId, operation: 'answer' as const, requestId: turn.turnId }
  const steps: LanguageModelUsage[] = []
  const streamBudget = createTurnRetryBudget(5, 90_000)
  let submitted = 0
  let usage: ReturnType<typeof answerUsage>
  let finishReason: FinishReason
  let reply: UIMessage | undefined
  const summary = thinkingSummary(writer)
  const refs = citationStream(sources)
  if (turn.scope.baseId)
    await reserveUsage(key, overhead.system + overhead.tools + inputTokens + summaryTokens + maxAnswerTokens)
  try {
    const result = streamText({
      ...modelSettings(input, signal, {
        async wrapStream({ doStream }) {
          async function openStream() {
            // 与轮次监控一致，权限或状态检查失败直接终止，不能当作网关限流。
            await checkActive(turn, sources.versionIds).catch((error) => controller.abort(error))
            signal.throwIfAborted()
            submitted++
            try {
              return await doStream()
            } catch (error) {
              if (isRateLimited(error)) submitted--
              throw error
            }
          }

          // 只重试当前步骤建流。返回流后的错误由原来的消费流程处理，不能重放工具。
          try {
            return await withRateLimitRetry(openStream, {
              ...streamBudget,
              signal,
              diagnostics: { entry: 'answer_stream', source: 'gateway', model: input.model, requestId: turn.turnId }
            })
          } catch (error) {
            signal.throwIfAborted()
            if (!isRateLimited(error)) throw error
            throw new HttpError(429, '回答模型限流，请稍后重试')
          }
        }
      }),
      instructions,
      messages,
      tools,
      toolChoice: 'auto',
      stopWhen: isStepCount(maxSteps),
      maxRetries: 0,
      maxOutputTokens: maxAnswerTokens,
      // 同一步发出多条查询时按顺序分配剩余容量和引用编号。
      toolCallConcurrency: 1,
      prepareStep({ messages, stepNumber }) {
        const fitted = fitToolStep(messages, budget)
        const currentTurn = fitted.slice(fitted.findLastIndex((message) => message.role === 'user'))
        sources.recordStep(currentTurn)
        sources.remainingTokens = Math.max(0, budget - estimateMessageTokens(currentTurn) - 256)
        return { messages: fitted, toolChoice: stepNumber === maxSteps - 1 ? 'none' : 'auto' }
      },
      onStepEnd({ usage }) {
        steps.push(usage)
      }
    })
    const parts = result.stream.pipeThrough(convertCitations(refs))
    reply = await streamReply(parts, tools, start, writer, summary)
    finishReason = await result.finishReason
  } finally {
    // 后续步骤被拒绝时，仍需结算先前已完成的步骤。
    usage = answerUsage(submitted, steps)
    if (turn.scope.baseId) {
      const status = await settleUsage(key, usage.totalTokens, submitted === 0)
      console.info('回答用量', JSON.stringify({ requestId: turn.turnId, model: input.model, submitted, status }))
    }
  }
  signal.throwIfAborted()
  // 模型可能在返回首段文字前就触发长度限制或内容过滤，仍需保存原因供回放。
  const limited = finishReason === 'length' || finishReason === 'content-filter'
  if (!reply || (!limited && reply.parts.every((p) => p.type === 'step-start'))) throw new Error('empty reply')
  reply.parts.unshift(...summary.parts())
  const notices: string[] = []
  if (missingHistoryFile) notices.push('部分历史附件已不存在，本轮已省略。需要参考时请重新上传。')
  if (finishReason === 'length') notices.push('回答达到长度限制，内容未完成。')
  else if (finishReason === 'content-filter') notices.push('部分回答被过滤，内容未完成。')
  else if (finishReason !== 'stop') notices.push('回答提前结束，内容未完成。')
  const { retrieval, versionIds } = sources
  const citations = finishReason === 'stop' ? refs.citations : []
  const metadata = {
    ...start,
    ...summary.metadata(),
    turnStatus: 'completed' as const,
    finishReason,
    answerStatus: finishReason === 'stop' ? 'answered' : 'partial',
    documentVersionIds: versionIds,
    citations: citationIds(citations),
    webSources: finishReason === 'stop' ? refs.webSources : [],
    retrieval: retrieval && storedReport(retrieval),
    usageDetails: retrieval && {
      ...overhead,
      question: questionTokens,
      history: Math.max(0, inputTokens - questionTokens),
      summary: summaryTokens,
      documents: retrieval.estimatedTokens,
      web: sources.webTokens,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens
    },
    ...(notices.length ? { notice: notices.join('') } : {}),
    endAt: Date.now()
  }
  return { reply, metadata, displayMetadata: { ...metadata, citations, retrieval }, finishReason }
}

// 先改正文，再由同一条流生成页面增量和待保存的回复。与页面一样，工具前的文字不参与最终引用。
function convertCitations(refs: ReturnType<typeof citationStream>) {
  type Part = TextStreamPart<ToolSet>
  let end: Extract<Part, { type: 'text-end' }> | undefined
  return new TransformStream<Part, Part>({
    transform(part, controller) {
      const reset = part.type === 'start-step' || part.type === 'reset-step' || part.type === 'tool-call'
      // 同一步的两个文本块可能分别写出「[K」和「6]」，等到步骤结束才冲掉残留字符。
      if (end && (reset || part.type === 'text-start' || part.type === 'finish-step' || part.type === 'finish')) {
        if (part.type !== 'text-start') {
          const tail = refs.write('', true)
          if (tail) controller.enqueue({ type: 'text-delta', id: end.id, text: tail })
        }
        controller.enqueue(end)
        end = undefined
      }
      if (reset) refs.startStep()
      if (part.type === 'text-delta') {
        const text = refs.write(part.text)
        if (text) controller.enqueue({ ...part, text })
      } else if (part.type === 'text-end') {
        end = { type: part.type, id: part.id, providerMetadata: part.providerMetadata }
      } else controller.enqueue(part)
    }
  })
}

async function streamReply(
  parts: ReadableStream<TextStreamPart<ToolSet>>,
  tools: ToolSet,
  start: { model: string },
  writer: UIMessageStreamWriter,
  summary: ReturnType<typeof thinkingSummary>
) {
  let reply: UIMessage | undefined
  const stream = toUIMessageStream({
    stream: parts,
    tools,
    sendReasoning: false,
    sendSources: false,
    generateMessageId: createIdGenerator({ prefix: 'msg', size: 16 }),
    messageMetadata: ({ part }) => {
      if (part.type === 'start') return start
      // 让摘要和正文经过同一条流，保留它们的到达顺序。
      if (part.type === 'raw') {
        const delta = summaryDelta(start.model, part.rawValue)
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
    if (chunk.done) return reply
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
}
