import type { ModelMessage } from 'ai'
import { estimateTokens } from '../../_shared/token-budget.ts'
import type { WebSource } from '@/app/ai/knowledge/citation-text'
import type { KnowledgeCitation, RetrievalItem, RetrievalReport } from '@/app/ai/knowledge/types'
import type { SearchResult } from '@/app/api/knowledge/search/retrieval'

export type TurnSources = ReturnType<typeof createTurnSources>

// SDK 将 execute 的返回值转成 UI 消息，只有 toModelOutput 会写进下一步模型输入。
export function createTurnSources() {
  const outputs = new Map<string, { value: string; tokens: number }>()
  const delivered = new Set<string>()
  const knowledge = new Map<string, Omit<KnowledgeCitation, 'order'>>()
  const candidates = new Map<string, RetrievalItem>()
  const web = new Map<string, WebSource>()
  let webTokens = 0
  let retrieval: RetrievalReport | undefined

  // 同名文档可能不同。只统计本次返回的引用，文档 ID 留在服务端。
  function countDocuments(passages: { ref: string }[]) {
    const refs = new Set(passages.map((passage) => passage.ref))
    const ids = new Set<string>()
    for (const { ref, documentId } of knowledge.values()) {
      if (refs.has(ref)) ids.add(documentId)
    }
    return ids.size
  }

  return {
    remainingTokens: 0,
    countDocuments,
    get knowledge() {
      return [...knowledge.values()].filter((source) => delivered.has(source.ref))
    },
    get versionIds() {
      return [...new Set(this.knowledge.map((item) => item.versionId))]
    },
    get retrieval() {
      if (!retrieval) return
      const items = retrieval.items.map((item) =>
        item.ref && !delivered.has(item.ref)
          ? { ...item, selected: false, ref: undefined, reason: '超出上下文预算' }
          : item
      )
      return { ...retrieval, items }
    },
    // 只有实际发出的请求才有本次 HTTP 状态。两种情况均未查片段，保留先前的报告与引用。
    addKnowledgeLimit(toolCallId: string, status: 'rate_limited' | 'skipped') {
      const facts =
        status === 'rate_limited'
          ? {
              stage: 'query_embedding',
              httpStatus: 429,
              notice: '问题向量化请求收到 HTTP 429，检索因限流未完成，尚未查询知识库片段。'
            }
          : {
              reason: 'prior_rate_limit',
              previousHttpStatus: 429,
              notice: '本轮此前的问题向量化请求收到 HTTP 429，本次检索未执行。'
            }
      const value = JSON.stringify({ status, ...facts, retryableThisTurn: false, passages: [] })
      outputs.set(toolCallId, { value, tokens: 0 })
      return { status, count: 0, ...(facts.reason && { reason: facts.reason }) }
    },
    addKnowledge(toolCallId: string, result: SearchResult) {
      const { selected, report, clarification, notice, reason } = result
      const status = result.status === 'ready' && clarification ? 'clarification' : result.status
      const passages = selected.map(({ text, ...source }) => {
        const ref = knowledge.get(source.chunkId)?.ref ?? 'K' + (knowledge.size + 1)
        knowledge.set(source.chunkId, { ...source, ref })
        const { name, headingPath, page, paragraph } = source
        return { ref, name, headingPath, page, paragraph, text }
      })
      const totalDocuments = status === 'empty' ? 0 : result.totalDocuments
      const matchedDocuments = totalDocuments === undefined ? undefined : countDocuments(passages)
      const value = JSON.stringify({
        status,
        reason,
        clarification,
        notice,
        totalDocuments,
        matchedDocuments,
        passages
      })
      outputs.set(toolCallId, { value, tokens: report.estimatedTokens })
      // 库不可用或比较对象不明确时尚未检索段落，不能把这次调用记为零命中。
      if (status !== 'ready') return { status, count: 0 }
      // 后续查询可能选中之前的候选，反过来不能抹掉已经送给模型的段落。
      for (const item of report.items) {
        if (candidates.get(item.chunkId)?.selected) continue
        candidates.set(item.chunkId, { ...item, ref: knowledge.get(item.chunkId)?.ref })
      }
      retrieval = {
        items: [...candidates.values()],
        elapsedMs: (retrieval?.elapsedMs ?? 0) + report.elapsedMs,
        estimatedTokens: retrieval?.estimatedTokens ?? 0
      }
      this.remainingTokens = Math.max(0, this.remainingTokens - report.estimatedTokens)
      return { status, count: selected.length, ...(reason && { reason }) }
    },
    get web() {
      return [...web.values()].filter((page) => delivered.has('W' + page.order))
    },
    get webTokens() {
      return webTokens
    },
    addWeb(toolCallId: string, pages: { url: string; title?: string | null; error?: unknown }[]) {
      let count = 0
      const results = pages.map((page) => {
        if (page.error) return page
        count++
        const { url } = page
        const prior = web.get(url)
        const order = prior?.order ?? web.size + 1
        web.set(url, { order, url, title: page.title?.trim() || prior?.title || url })
        return { ref: 'W' + order, ...page }
      })
      const value = JSON.stringify({ results })
      const tokens = estimateTokens(value)
      this.remainingTokens = Math.max(0, this.remainingTokens - tokens)
      outputs.set(toolCallId, { value, tokens })
      const status = count === pages.length ? 'ok' : count ? 'partial' : 'failed'
      return { status, count }
    },
    // 工具执行时还不知道本步模型实际生成了多长的调用。裁剪完成后才确认本轮真正交付过的编号。
    recordStep(messages: ModelMessage[]) {
      for (const message of messages) {
        if (message.role !== 'tool') continue
        for (const part of message.content) {
          if (part.type !== 'tool-result' || part.output.type !== 'text') continue
          const pending = outputs.get(part.toolCallId)
          if (!pending) continue
          outputs.delete(part.toolCallId)
          const { value } = part.output
          const result = JSON.parse(value)
          const entries = result.passages ?? result.results
          for (const entry of entries) if (entry.ref) delivered.add(entry.ref)
          if (!entries.length) continue
          const tokens = value === pending.value ? pending.tokens : estimateTokens(value)
          if (result.passages && retrieval) retrieval.estimatedTokens += tokens
          else webTokens += tokens
        }
      }
    },
    toModelOutput({ toolCallId, output }: { toolCallId: string; output: unknown }) {
      return { type: 'text' as const, value: outputs.get(toolCallId)?.value ?? JSON.stringify(output) }
    }
  }
}
