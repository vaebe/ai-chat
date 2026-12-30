import { estimateTokens } from '../../_shared/token-budget.ts'
import type { WebSource } from '@/app/ai/knowledge/citation-text'
import type { KnowledgeCitation, RetrievalItem, RetrievalReport } from '@/app/ai/knowledge/types'
import type { SearchResult } from '@/app/api/knowledge/search/retrieval'

export type TurnSources = ReturnType<typeof createTurnSources>

// SDK 将 execute 的返回值转成 UI 消息，只有 toModelOutput 会写进下一步模型输入。
export function createTurnSources() {
  const outputs = new Map<string, string>()
  const knowledge = new Map<string, Omit<KnowledgeCitation, 'order'>>()
  const candidates = new Map<string, RetrievalItem>()
  const web = new Map<string, WebSource>()
  let webTokens = 0
  let retrieval: RetrievalReport | undefined
  return {
    remainingTokens: 0,
    get knowledge() {
      return [...knowledge.values()]
    },
    get versionIds() {
      return [...new Set(this.knowledge.map((item) => item.versionId))]
    },
    get retrieval() {
      return retrieval
    },
    addKnowledge(toolCallId: string, { status, selected, report, clarification, notice }: SearchResult) {
      const passages = selected.map(({ text, ...source }) => {
        const ref = knowledge.get(source.chunkId)?.ref ?? 'K' + (knowledge.size + 1)
        knowledge.set(source.chunkId, { ...source, ref })
        const { name, headingPath, page, paragraph } = source
        return { ref, name, headingPath, page, paragraph, text }
      })
      // 后续查询可能选中之前的候选，反过来不能抹掉已经送给模型的段落。
      for (const item of report.items) {
        if (candidates.get(item.chunkId)?.selected) continue
        candidates.set(item.chunkId, { ...item, ref: knowledge.get(item.chunkId)?.ref })
      }
      retrieval = {
        items: [...candidates.values()],
        elapsedMs: (retrieval?.elapsedMs ?? 0) + report.elapsedMs,
        estimatedTokens: (retrieval?.estimatedTokens ?? 0) + report.estimatedTokens
      }
      this.remainingTokens = Math.max(0, this.remainingTokens - report.estimatedTokens)
      outputs.set(toolCallId, JSON.stringify({ status, clarification, notice, passages }))
      return { status, count: selected.length }
    },
    get web() {
      return [...web.values()]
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
      webTokens += tokens
      this.remainingTokens = Math.max(0, this.remainingTokens - tokens)
      outputs.set(toolCallId, value)
      const status = count === pages.length ? 'ok' : count ? 'partial' : 'failed'
      return { status, count }
    },
    toModelOutput({ toolCallId, output }: { toolCallId: string; output: unknown }) {
      return { type: 'text' as const, value: outputs.get(toolCallId) ?? JSON.stringify(output) }
    }
  }
}
