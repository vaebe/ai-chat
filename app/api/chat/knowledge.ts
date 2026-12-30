import 'server-only'
import { createIdGenerator, streamText, type UIMessage } from 'ai'
import { HttpError } from '@/lib/http'
import type { UsageDetails } from '@/app/ai/knowledge/types'
import { citationStream } from '@/app/ai/knowledge/citation-text'
import { citationIds, storedReport } from '@/app/ai/knowledge/server/citations'
import { isRateLimited, reserveUsage, settleUsage } from '@/app/ai/knowledge/server/usage'
import { searchKnowledge } from '@/app/api/knowledge/search/query'
import { emptySearch, type SearchResult } from '@/app/api/knowledge/search/retrieval'
import { estimateTokens } from '@/app/ai/token-budget'
import { conversationContext } from '@/app/ai/server/history'
import { checkActive } from '@/app/ai/server/turns'
import { insufficient, knowledgePrompt } from './prompts.ts'
import { fitWebResults, maxAnswerTokens } from './context.ts'
import { modelSettings, type ChatContext } from './model.ts'
import { summaryDelta, thinkingSummary } from './thinking-summary.ts'
import { searchPublic } from './tools/keenable.ts'

const createMessageId = createIdGenerator({ prefix: 'msg', size: 16 })
const responses = {
  empty: '所选知识库暂无资料，请先导入文档。',
  indexing: '资料仍在处理中，请稍后再试。',
  failed: '资料处理失败，请检查文档状态并重试。',
  ready: insufficient + '。'
}

// 仅向公开服务发送本轮明确确认的搜索词。
async function publicSearch(query: string | undefined, signal: AbortSignal, budget: number) {
  if (!query) return { pages: [], notice: '' }
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), 12000)
  try {
    const results = await searchPublic(query, AbortSignal.any([signal, timeout.signal]))
    const pages = fitWebResults(results, Math.min(2300, Math.floor(budget / 4)))
    return { pages, notice: pages.length ? '' : '没有可用的公开搜索结果。' }
  } catch {
    signal.throwIfAborted()
    return { pages: [], notice: '公开搜索暂不可用。' }
  } finally {
    clearTimeout(timer)
  }
}

async function* generateFromKnowledge(
  { turn, input, signal }: ChatContext,
  context: ReturnType<typeof knowledgePrompt>,
  versions: string[]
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
      if (part.type === 'text-delta' || part.type === 'raw') yield part
    }
    const usage = await result.totalUsage
    // SDK 合计时把单项缺失视作 0，不能用这样的总数确认实际消耗。
    const { inputTokens, outputTokens } = usage
    if (inputTokens !== undefined && Number.isInteger(inputTokens) && inputTokens >= 0)
      context.usageDetails.inputTokens = inputTokens
    if (outputTokens !== undefined && Number.isInteger(outputTokens) && outputTokens >= 0)
      context.usageDetails.outputTokens = outputTokens
    if (context.usageDetails.inputTokens !== undefined && context.usageDetails.outputTokens !== undefined)
      actual = usage.totalTokens
    if ((await result.finishReason) !== 'stop') throw new HttpError(502, '回答未完成，请重新提问')
  } catch (error) {
    if (rejected) throw new HttpError(429, '回答模型繁忙，请稍后再试')
    throw error
  } finally {
    await settleUsage(key, actual, !submitted || rejected)
  }
}

export async function knowledgeChat(chat: ChatContext, question: string, track: (ids: string[]) => void) {
  const {
    writer,
    turn,
    input: { model, publicQuery },
    budget,
    history,
    signal
  } = chat
  const { knowledgeMode, baseIds, scopeRevision } = turn.scope
  if (baseIds.length !== 1) throw new HttpError(409, '请重新选择一个知识库')
  const messageId = createMessageId()
  const stage = (stage: string) => writer.write({ type: 'data-knowledge', data: { stage }, transient: true })
  const start = { model, availableTools: [], createdAt: Date.now(), turnId: turn.turnId, scopeRevision, knowledgeMode }
  writer.write({ type: 'start', messageId, messageMetadata: start })
  stage('searching')
  const web = await publicSearch(publicQuery, signal, budget)
  if (publicQuery) await checkActive(turn, [])
  const context = await conversationContext(turn, history)
  let result: SearchResult
  let failure = ''
  try {
    const overhead = estimateTokens(JSON.stringify({ question, web: web.pages })) + 640
    result = await searchKnowledge({
      userId: turn.userId,
      baseId: baseIds[0],
      query: question,
      requestId: turn.turnId,
      guard: { signal, check: () => checkActive(turn, context.versionIds) },
      budget: Math.max(0, budget - overhead)
    })
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof HttpError && [404, 409].includes(error.status)) throw error
    failure = error instanceof HttpError && [429, 503].includes(error.status) ? error.message : '资料检索失败，请重试。'
    result = emptySearch('failed')
  }
  const { selected, report } = result
  const versions = [...new Set(selected.map((source) => source.versionId))]
  const noEvidence = failure || result.clarification || responses[result.status]
  const notices = [web.notice, result.notice]
  if (web.pages.length && !selected.length)
    notices.push((failure || result.clarification || '所选库未找到依据。') + '仅参考公开网页。')
  const useModel = !!(selected.length || web.pages.length)
  const dependencies = [...new Set([...versions, ...(useModel ? context.versionIds : [])])]
  track(dependencies)
  await checkActive(turn, dependencies)
  signal.throwIfAborted()
  const refs = citationStream(selected, web.pages.length)
  const summary = thinkingSummary(writer)
  const textId = 'answer'
  let text = ''
  function append(delta: string) {
    if (!delta) return
    summary.answer(delta)
    text += delta
    writer.write({ type: 'text-delta', id: textId, delta })
  }
  writer.write({ type: 'start-step' })
  writer.write({ type: 'text-start', id: textId })
  let usageDetails: UsageDetails | undefined
  if (!useModel) {
    append(noEvidence)
  } else {
    stage('answering')
    const input = knowledgePrompt(question, selected, context.history, turn.scope, budget, {
      summary: context.summary,
      web: web.pages,
      notice: notices.filter(Boolean).join(' ')
    })
    usageDetails = input.usageDetails
    for await (const part of generateFromKnowledge(chat, input, dependencies)) {
      if (part.type === 'text-delta') append(refs.write(part.text))
      else {
        const delta = summaryDelta(model, part.rawValue)
        if (delta) summary.append(delta)
      }
    }
    append(refs.write('', true))
    if (!text.trim()) throw new HttpError(502, '模型未返回回答，请重新提问')
    stage('verifying')
  }
  writer.write({ type: 'text-end', id: textId })
  writer.write({ type: 'finish-step' })
  const answerStatus =
    failure && !useModel
      ? 'failed'
      : !useModel || text.trim().startsWith(insufficient) || text.trim().startsWith('现有资料没有提供足够依据')
        ? 'insufficient'
        : refs.invalid || (!refs.citations.length && !refs.citedPages.size)
          ? 'unverified'
          : 'answered'
  if (answerStatus === 'answered' && refs.citedPages.size && !refs.citations.length && selected.length)
    notices.push('本轮只引用了公开网页，未引用库内资料。')
  if (selected.length && !result.allChunksSelected)
    notices.push(`本轮有 ${selected.length} 段库内原文送入模型，未覆盖全部资料。`)
  const citations = answerStatus === 'answered' ? refs.citations : []
  const metadata = {
    ...start,
    ...summary.metadata(),
    answerStatus,
    endAt: Date.now(),
    documentVersionIds: versions,
    turnStatus: answerStatus === 'failed' ? ('failed' as const) : ('completed' as const),
    citations: citationIds(citations),
    retrieval: storedReport(report),
    usageDetails,
    // 只保存已引用的页面，原序号要与流式正文中的〔网N〕一致。
    webSources:
      answerStatus === 'answered'
        ? web.pages.flatMap(({ title, url }, i) => (refs.citedPages.has(i + 1) ? [{ title, url, order: i + 1 }] : []))
        : [],
    notice: notices.filter(Boolean).join(' ') || undefined
  }
  const reply: UIMessage = { id: messageId, role: 'assistant', parts: [...summary.parts(), { type: 'text', text }] }
  // 历史和摘要版本只用于本轮复核，不累积写入来源。展开的引用仅在提交后发给客户端。
  return {
    reply,
    metadata,
    displayMetadata: { ...metadata, citations, retrieval: report },
    dependencies,
    finishReason: 'stop' as const
  }
}
