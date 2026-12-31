import { ApiError } from '@/lib/request'
import { getTurnStatus } from '@/app/ai/api'
import { answerStart, maxMessageLength } from '@/app/ai/message-parts'
import type { UIMessage } from 'ai'
import { DEFAULT_CONVERSATION_NAME, type ChatDraft } from '@/app/ai/conversation'
import type { WebSource } from '@/app/ai/knowledge/citation-text'
import type { KnowledgeScope, KnowledgeCitation, RetrievalReport, UsageDetails } from '@/app/ai/knowledge/types'

export type KnowledgeStage = 'uploading' | 'searching' | 'answering'
export type ChatMetadata = {
  turnId?: string
  thinkingElapsedMs?: number
  thinkingDurationMs?: number
  turnStatus?: string
  deadline?: number
  scopeRevision?: number
  baseId?: string | null
  answerStatus?: 'answered' | 'partial' | 'failed' | 'cancelled'
  citations?: KnowledgeCitation[]
  webSources?: WebSource[]
  retrieval?: RetrievalReport
  usageDetails?: UsageDetails
  notice?: string
}

export function chooseBase(scope: KnowledgeScope, base: { id: string; name: string } | null): KnowledgeScope {
  return {
    scopeRevision: scope.scopeRevision,
    needsReselection: false,
    baseId: base?.id ?? null,
    baseName: base?.name ?? null
  }
}

export function prepareScopeUpdate(scope: KnowledgeScope, baseId: string | null) {
  // 原库已删除时，即使两边都是 null，也要明确提交清空选择。
  if (!scope.needsReselection && scope.baseId === baseId) return null
  return { baseId, expectedRevision: scope.scopeRevision }
}

// 只提交版本和本轮设置，选库以服务端保存的记录为准。
export function prepareTurn(draft: ChatDraft, scope: KnowledgeScope) {
  if (scope.needsReselection) throw new Error('所选知识库已删除，请重新选择')
  const parts: UIMessage['parts'] = [...draft.files]
  if (draft.text) parts.push({ type: 'text', text: draft.text })
  return {
    parts,
    body: {
      model: draft.model,
      reasoningEffort: draft.reasoningEffort,
      scopeRevision: scope.scopeRevision,
      userTools: { enableWebSearch: draft.webSearchEnabled }
    }
  }
}

export function isScopeConflict(error: unknown) {
  return typeof error === 'object' && error !== null && 'statusCode' in error && error.statusCode === 409
}

export function restoreDraft(text: string, next?: string) {
  const merged = [text, next].filter(Boolean).join('\n')
  if (merged.length <= maxMessageLength) return merged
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
    baseId: current?.baseId,
    thinkingDurationMs: current?.thinkingDurationMs
  }
  if (status === 'failed') metadata.notice = '未能确认保存，请先复制需要的文字。'
  // 工具结果和流式引用也可能含有出处。未确认保存时只保留已显示的文字和公开思考摘要。
  const parts: UIMessage['parts'] = []
  const start = answerStart(last.parts)
  for (const [index, part] of last.parts.entries()) {
    if (part.type === 'text' && index >= start) parts.push({ type: 'text', text: part.text })
    if (part.type === 'data-thinking-summary') parts.push(part)
  }
  return [...messages.slice(0, -1), { ...last, parts, metadata }]
}

export type ClientMessage = Pick<UIMessage, 'id' | 'role' | 'parts'> & {
  createdAt: string
  metadata: ChatMetadata
}

export function replayMessages(messages: ClientMessage[], now = Date.now()): UIMessage[] {
  return messages.map((message) => {
    const { id, role, createdAt, metadata } = message
    if (role !== 'user' || metadata.turnId !== id || metadata.turnStatus !== 'processing') return message
    // 路由最长运行 300 秒。刷新不会给已经卡住的轮次重置等待时间。
    const deadline = Math.min(now, Date.parse(createdAt)) + 300_000
    const turnStatus = deadline <= now ? 'timeout' : 'processing'
    return { ...message, metadata: { ...metadata, deadline, turnStatus } }
  })
}

export function canStopLocally(error: unknown, scope: KnowledgeScope | undefined, sending: boolean) {
  return (
    sending &&
    scope?.baseId === null &&
    !scope.needsReselection &&
    error instanceof ApiError &&
    error.statusCode === 501
  )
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

export function shouldTitleAfterReload(name: string, previous: UIMessage[], first?: ClientMessage) {
  if (name !== DEFAULT_CONVERSATION_NAME || first?.role !== 'user' || first.metadata.turnId !== first.id) return false
  // 首次打开时回答可能已经保存。后续重读只有从等待首轮转到结束时才补取一次。
  if (previous.length && waitingTurn(previous)?.turnId !== first.id) return false
  const { turnStatus } = first.metadata
  return turnStatus === 'completed' || turnStatus === 'failed' || turnStatus === 'cancelled'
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
