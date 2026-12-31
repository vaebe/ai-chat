import 'server-only'
import { tool } from 'ai'
import { z } from 'zod'
import { HttpError } from '@/lib/http'
import { QueryEmbeddingRateLimitError } from '@/app/api/knowledge/search/embedding'
import { embeddingModel } from '@/app/api/knowledge/search/profile'
import { searchKnowledge } from '@/app/api/knowledge/search/query'
import { emptySearch, searchQuery } from '@/app/api/knowledge/search/retrieval'
import { checkActive, type Turn } from '../turns.ts'
import type { TurnSources } from './sources.ts'

export const searchRetry = { maxRetries: 5 } as const

export function knowledgeTool(turn: Turn, baseId: string, sources: TurnSources, controller: AbortController) {
  let limited = false
  return tool({
    description: '检索当前知识库中的相关文档片段，引用时标注返回的编号，如 [K2]。',
    inputSchema: z.strictObject({
      query: searchQuery.describe('结合上下文补全用户的检索问题，保留关键术语、名称和编号。')
    }),
    async execute({ query }, { toolCallId, abortSignal }) {
      const signal = abortSignal ? AbortSignal.any([controller.signal, abortSignal]) : controller.signal
      signal.throwIfAborted()
      const requestId = turn.turnId + '/' + toolCallId
      const diagnostics = { entry: 'chat_search', source: 'gateway', model: embeddingModel, requestId }

      // 同一步可能已排队多条查询。最终限流后直接返回，连用量也不再预占。
      if (limited) {
        console.info('限流处理', JSON.stringify({ ...diagnostics, result: 'skipped', reason: 'prior_rate_limit' }))
        return sources.addKnowledgeLimit(toolCallId, 'skipped')
      }

      try {
        const result = await searchKnowledge({
          userId: turn.userId,
          baseId,
          query,
          requestId,
          guard: { signal, check: () => checkActive(turn, sources.versionIds) },
          retry: { ...searchRetry, diagnostics },
          budget: sources.remainingTokens
        })
        return sources.addKnowledge(toolCallId, result)
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof QueryEmbeddingRateLimitError) {
          limited = true
          return sources.addKnowledgeLimit(toolCallId, 'rate_limited')
        }
        // SDK 默认把工具错误交给模型，停止和失去资料访问权则要中止整轮。
        if (error instanceof HttpError && [401, 403, 404, 409].includes(error.status)) {
          controller.abort(error)
          throw error
        }
        return sources.addKnowledge(toolCallId, emptySearch('failed'))
      }
    },
    toModelOutput: sources.toModelOutput
  })
}
