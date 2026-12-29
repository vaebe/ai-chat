import './offline.mjs'
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test'
import { fixture } from './import-fixtures.mjs'

const { emptyScope } = await import('@/app/ai/knowledge/server/scope')
const { HttpError } = await import('@/lib/http')
export const { isRateLimited } = await import('@/app/ai/knowledge/server/usage')

const { llamaParse } = await import('@/app/ai/knowledge/import/server/cloud')
export const uploads = fixture({ cloud: llamaParse('offline', (...args) => state.onCloudRequest(...args)) })
export const imports = uploads.api

export const state = {
  scope: emptyScope(),
  user: 'A',
  authCalls: 0,
  saved: [],
  searches: 0,
  reservations: [],
  calls: [],
  seen: new Set()
}
export const modelContextWindow = async (model) => state.windows?.[model]
export const auth = async () => {
  state.authCalls++
  return { userId: state.user }
}
export const searchPublic = (query) => state.searchPublic(query)
export const sql = async (...args) =>
  state.query
    ? state.query(...args)
    : [
        {
          ...state.scope,
          bases: state.scope.bases.length ? state.scope.bases : state.scope.baseIds.map((id) => ({ id, name: id }))
        }
      ]
export const transaction = async (run) => run(sql)
export const db = {
  orm: {
    public: {
      AiConversation: {
        where({ id, userId, deletedAt }) {
          const owned = id === 'chat' && userId === 'A' && deletedAt === null && !state.removed
          return {
            select: () => ({ first: () => (owned ? { id } : null) }),
            include: () => ({ first: () => (owned ? { id, messages: state.history ?? [] } : null) })
          }
        }
      },
      AiMessage: {
        where({ id, userId, deletedAt, role }) {
          return {
            where(predicate) {
              const owned = predicate({
                conversation: { some: (q) => q.userId === 'A' && q.deletedAt === null && !state.removed }
              })
              const row = state.history?.find(
                (m) => m.id === id && userId === 'A' && role === m.role && deletedAt === null
              )
              return { select: () => ({ first: () => (owned && row ? { ...row, conversationId: 'chat' } : null) }) }
            }
          }
        }
      }
    }
  }
}
function remember(message, metadata) {
  state.history?.push({ ...message, parts: JSON.stringify(message.parts), metadata: JSON.stringify(metadata) })
}
export const fingerprint = JSON.stringify
export const claimTurn = async (turn, message) => {
  if (state.seen.has(turn.turnId)) return 'completed'
  state.seen.add(turn.turnId)
  remember(message, {
    turnId: turn.turnId,
    knowledgeMode: turn.scope.knowledgeMode,
    scopeRevision: turn.scope.scopeRevision,
    turnStatus: 'completed'
  })
}
export const completeTurn = async (turn, message, metadata) => {
  if (state.onCommit) {
    const conflict = await state.onCommit(turn, message, metadata)
    if (conflict) return conflict
  }
  remember(message, metadata)
  state.saved.push({ turn, message, metadata })
  return { written: true, turnStatus: metadata.turnStatus }
}
export const checkActive = async (turn, versions) => {
  if (state.stopped || state.removed) throw new HttpError(409, '本轮已停止')
  if (state.deleted && versions.includes(state.deleted)) throw new HttpError(404, '资料已删除，请重新提问')
}
export const failRecordedTurn = async () => {
  state.failed = true
}
export const reserveUsage = async (key) => {
  state.reservations.push(key)
  state.onReserve?.()
}
export const settleUsage = async (key, tokens, released) => {
  state.actual = { key, tokens, released }
}
export const searchKnowledge = async (input) => {
  state.searches++
  if (state.search) return state.search(input)
  return {
    status: 'ready',
    report: { items: [], estimatedTokens: 20, elapsedMs: 1 },
    selected: [
      {
        ref: 'K1',
        name: '手册',
        documentId: 'doc',
        versionId: 'v1',
        chunkId: 'c1',
        headingPath: '网页',
        text: '私有示例原文'
      }
    ]
  }
}
export function gateway(model) {
  if (state.provider) return state.provider(model)
  return new MockLanguageModelV4({
    doStream: async (options) => {
      state.calls.push(options)
      const suffix =
        state.scope.knowledgeMode === 'off'
          ? '。'
          : JSON.stringify(options.prompt).includes('测试摘要')
            ? '[K1][W1]'
            : '[K1]'
      const deltas = state.deltas ?? ['模拟回复', suffix]
      return {
        stream: convertArrayToReadableStream([
          { type: 'stream-start', warnings: [] },
          ...(deltas.length ? [{ type: 'text-start', id: 'x' }] : []),
          ...deltas.map((delta) => ({ type: 'text-delta', id: 'x', delta })),
          ...(state.interrupted ? [{ type: 'error', error: new Error('provider failed') }] : []),
          ...(deltas.length ? [{ type: 'text-end', id: 'x' }] : []),
          {
            type: 'finish',
            finishReason: { unified: state.finishReason ?? 'stop', raw: state.finishReason ?? 'stop' },
            usage: state.usage ?? { inputTokens: { total: 18 }, outputTokens: { total: 3 } }
          }
        ])
      }
    }
  })
}
