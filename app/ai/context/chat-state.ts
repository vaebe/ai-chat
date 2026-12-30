import { ApiError } from '@/lib/request'
import { getTurnStatus } from '@/app/ai/api'
import type { UIMessage } from 'ai'
import type { AiMessage, ChatDraft } from '@/app/ai/conversation'
import type { KnowledgeScope, KnowledgeCitation, RetrievalReport, UsageDetails } from '@/app/ai/knowledge/types'

export type KnowledgeStage = 'uploading' | 'searching' | 'answering' | 'verifying'
export type ChatMetadata = {
  turnId?: string
  thinkingElapsedMs?: number
  thinkingDurationMs?: number
  turnStatus?: string
  deadline?: number
  scopeRevision?: number
  knowledgeMode?: KnowledgeScope['knowledgeMode']
  answerStatus?: 'answered' | 'partial' | 'insufficient' | 'unverified' | 'failed' | 'cancelled'
  citations?: KnowledgeCitation[]
  webSources?: { url: string; title: string; order?: number }[]
  retrieval?: RetrievalReport
  usageDetails?: UsageDetails
  notice?: string
}

export const ordinaryScope: KnowledgeScope = {
  knowledgeMode: 'off',
  scopeRevision: 0,
  baseIds: [],
  bases: [],
  needsReselection: false
}

export function chooseBases(scope: KnowledgeScope, bases: KnowledgeScope['bases']): KnowledgeScope {
  return {
    ...scope,
    needsReselection: false,
    bases,
    baseIds: bases.map((base) => base.id),
    knowledgeMode: !bases.length ? 'off' : scope.knowledgeMode === 'mixed' ? 'mixed' : 'strict'
  }
}

// 只发用户消息和本轮已确认的查询词，选库范围以服务端保存的版本为准。
export function prepareTurn(draft: ChatDraft, scope: KnowledgeScope) {
  if (scope.needsReselection) throw new Error('所选知识库已删除，请重新选择')
  if (scope.knowledgeMode !== 'off' && draft.files.length) throw new Error('请先移除附件或导入知识库')
  const query = scope.knowledgeMode === 'mixed' ? draft.publicQuery?.trim() : undefined
  const parts: UIMessage['parts'] = [...draft.files, { type: 'text', text: draft.text || 'Sent with attachments' }]
  return {
    parts,
    body: {
      model: draft.model,
      reasoningEffort: draft.reasoningEffort,
      scopeRevision: scope.scopeRevision,
      userTools: { enableWebSearch: scope.knowledgeMode === 'off' && draft.webSearchEnabled },
      ...(query ? { publicQuery: query } : {})
    }
  }
}

export function isScopeConflict(error: unknown) {
  return typeof error === 'object' && error !== null && 'statusCode' in error && error.statusCode === 409
}

export function restoreDraft(text: string, next?: string) {
  return [text, next].filter(Boolean).join('\n')
}

export function interruptedTurn(
  messages: UIMessage[],
  turnId: string,
  status: 'failed' | 'cancelled' | 'local'
): UIMessage[] {
  const last = messages.at(-1)
  if (last?.role === 'user' && last.id === turnId) {
    return [...messages.slice(0, -1), { ...last, metadata: { turnId, turnStatus: status } }]
  }
  if (!last || last.role !== 'assistant' || messages.at(-2)?.id !== turnId) return messages
  const current = last.metadata as ChatMetadata | undefined
  const metadata: ChatMetadata = {
    turnId,
    turnStatus: status,
    answerStatus: status === 'local' ? undefined : status,
    citations: [],
    knowledgeMode: current?.knowledgeMode,
    thinkingDurationMs: current?.thinkingDurationMs
  }
  if (status === 'failed') metadata.notice = '未能确认保存，请先复制需要的文字。'
  // 工具结果和流式引用也可能含有出处。未确认保存时只保留已显示的文字和公开思考摘要。
  const parts: UIMessage['parts'] = []
  for (const part of last.parts) {
    if (part.type === 'text') parts.push({ type: 'text', text: part.text })
    if (part.type === 'data-thinking-summary') parts.push(part)
  }
  return [...messages.slice(0, -1), { ...last, parts, metadata }]
}

export function replayMessages(messages: AiMessage[], now = Date.now()): UIMessage[] {
  return messages.map(({ parts, metadata, id, role, createdAt }) => {
    const meta = JSON.parse(metadata ?? '{}')
    if (role === 'user' && meta?.turnId === id && meta.turnStatus === 'processing') {
      // 路由最长运行 300 秒。刷新不会给已经卡住的轮次重置等待时间。
      const started = new Date(createdAt).getTime()
      meta.deadline = Math.min(now, Number.isFinite(started) ? started : now) + 300_000
      if (meta.deadline <= now) meta.turnStatus = 'timeout'
    }
    return { parts: JSON.parse(parts), metadata: meta, role: role as UIMessage['role'], id }
  })
}

export function canStopLocally(error: unknown, scope: KnowledgeScope | undefined, sending: boolean) {
  return sending && scope?.knowledgeMode === 'off' && error instanceof ApiError && error.statusCode === 501
}

export function retryTurnStatus(error: unknown) {
  return error instanceof ApiError && (error.statusCode === 0 || error.statusCode === 503)
}

export function waitingTurn(messages: UIMessage[]) {
  const pending = messages.findLast((message) => {
    const meta = message.metadata as ChatMetadata | undefined
    return message.role === 'user' && meta?.turnId === message.id && meta.turnStatus === 'processing'
  })
  const deadline = (pending?.metadata as ChatMetadata | undefined)?.deadline
  if (pending && deadline !== undefined) return { turnId: pending.id, deadline }
}

// 只查轮次状态，结束后再取一次完整对话。单次请求慢时不叠加查询，离页后忽略未完成的响应。
export function watchRecordedTurn(
  key: { id: string; turnId: string },
  deadline: number,
  finish: (result: 'reload' | 'timeout' | 'unavailable') => void
) {
  let disposed = false
  const timeout = setTimeout(() => done('timeout'), Math.max(0, deadline - Date.now()))
  let timer = setTimeout(check, 2000)
  function dispose() {
    disposed = true
    clearTimeout(timer)
    clearTimeout(timeout)
  }
  function done(result: Parameters<typeof finish>[0]) {
    if (disposed) return
    dispose()
    finish(result)
  }
  async function check() {
    try {
      const { data } = await getTurnStatus(key)
      if (data.status !== 'processing') return done('reload')
    } catch (error) {
      if (!retryTurnStatus(error)) return done('unavailable')
    }
    if (!disposed) timer = setTimeout(check, 2000)
  }
  return dispose
}
