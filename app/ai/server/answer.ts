import type { UIMessage, UIMessageStreamWriter } from 'ai'
import { HttpError } from '@/lib/http'
import type { UsageDetails } from '../knowledge/types.ts'
import { citationStream } from '@/app/ai/knowledge/citation-text'
import { citationIds, storedReport } from '../knowledge/server/citations.ts'
import { insufficient, knowledgePrompt } from '@/app/api/chat/prompts'
import { fitWebResults, type PublicPage } from './context.ts'
import { conversationContext, type HistoryStore } from './history.ts'
import { estimateTokens } from '@/app/ai/token-budget'
import { emptySearch, type SearchInput, type SearchResult } from '../knowledge/search/retrieval.ts'
import type { Turn, TurnMeta, TurnStatus } from './turns.ts'

type AnswerParams = {
  turn: Turn
  question: string
  publicQuery?: string
  model: string
  budget: number
  history: UIMessage[]
  messageId: string
}
type AnswerServices = {
  signal?: AbortSignal
  ordinary: () => Promise<void>
  search: (input: SearchInput) => Promise<SearchResult>
  searchWeb: (query: string) => Promise<PublicPage[]>
  historyStore?: HistoryStore
  check: (turn: Turn, versions: string[]) => Promise<void>
  generate: (
    input: ReturnType<typeof knowledgePrompt>,
    onUsage: (usage: Pick<UsageDetails, 'inputTokens' | 'outputTokens'>) => void,
    versions: string[]
  ) => AsyncIterable<string>
  save: (turn: Turn, reply: UIMessage, meta: TurnMeta & Record<string, unknown>) => Promise<{ turnStatus: TurnStatus }>
}
const responses = {
  empty: '所选知识库暂无资料，请先导入文档。',
  indexing: '资料仍在处理中，请稍后再试。',
  failed: '资料处理失败，请检查文档状态并重试。',
  ready: insufficient + '。'
}

// 搜索回调只有本轮已确认的公开词一个参数，禁止自动拼入私有问题、历史、文档或摘要。
async function publicSearch(query: string | undefined, search: AnswerServices['searchWeb'], budget: number) {
  if (!query) return { pages: [], notice: '' }
  try {
    const pages = fitWebResults(await search(query), Math.min(2300, Math.floor(budget / 4)))
    return { pages, notice: pages.length ? '' : '没有可用的公开搜索结果。' }
  } catch {
    return { pages: [], notice: '公开搜索暂不可用。' }
  }
}

export async function answerTurn(writer: UIMessageStreamWriter, params: AnswerParams, services: AnswerServices) {
  const { turn, question, model, budget, history, messageId, publicQuery } = params
  const { knowledgeMode, baseIds, scopeRevision } = turn.scope
  if (publicQuery && knowledgeMode !== 'mixed') throw new HttpError(400, '当前模式不支持公开搜索')
  if (knowledgeMode === 'off' && !baseIds.length) return services.ordinary()
  if (knowledgeMode === 'off' || !baseIds.length) throw new HttpError(409, '请选择知识库')
  const stage = (stage: string) => writer.write({ type: 'data-knowledge', data: { stage }, transient: true })
  const start = { model, availableTools: [], createdAt: Date.now(), turnId: turn.turnId, scopeRevision, knowledgeMode }
  writer.write({ type: 'start', messageId, messageMetadata: start })
  stage('searching')
  const web = await publicSearch(publicQuery, services.searchWeb, budget)
  if (publicQuery) await services.check(turn, [])
  const context = await conversationContext(turn, history, services.historyStore)
  let result: SearchResult
  let failure = ''
  try {
    const overhead = estimateTokens(JSON.stringify({ question, web: web.pages })) + 640
    result = await services.search({
      userId: turn.userId,
      baseIds,
      query: question,
      requestId: turn.turnId,
      previous: context.previous,
      guard: { signal: services.signal, check: () => services.check(turn, context.versionIds) },
      budget: Math.max(0, budget - overhead)
    })
  } catch (error) {
    services.signal?.throwIfAborted()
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
  await services.check(turn, dependencies)
  const refs = citationStream(selected, web.pages.length)
  const textId = 'answer'
  let text = ''
  function append(delta: string) {
    if (!delta) return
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
    for await (const delta of services.generate(
      input,
      (usage) => Object.assign(input.usageDetails, usage),
      dependencies
    ))
      append(refs.write(delta))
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
  const reply: UIMessage = { id: messageId, role: 'assistant', parts: [{ type: 'text', text }] }
  // 保存确认前只推正文；数据库只存候选 ID 和分数，不存检索原文、向量或网页摘要。
  // 历史和摘要依赖也要复核，但不把历次依赖累积写入本轮的来源。
  const saved = await services.save({ ...turn, dependencies }, reply, metadata).catch(() => {
    throw new HttpError(503, '回复未保存，刷新后将丢失，请先复制需要的内容')
  })
  if (saved.turnStatus !== metadata.turnStatus) {
    throw new HttpError(409, saved.turnStatus === 'cancelled' ? '本轮已停止' : '资料已失效，回复未保存')
  }
  writer.write({ type: 'finish', finishReason: 'stop', messageMetadata: { ...metadata, citations, retrieval: report } })
}
