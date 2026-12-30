import 'server-only'
import { createHash } from 'node:crypto'
import type { UIMessage } from 'ai'
import type { ChatInput } from './request.ts'
import { HttpError, missing } from '@/lib/http'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'
import { sql, transaction, type Query } from '@/lib/db'
import { lockImports, checkRevision, lockConversation, readScope } from '@/app/api/_shared/conversation-knowledge'
import { availableVersions } from '@/app/api/knowledge/citations'
import type { VersionSource } from '@/app/api/knowledge/versions'

export type TurnStatus = 'processing' | 'completed' | 'cancelled' | 'failed'
export type TurnKey = { userId: string; id: string; turnId: string }
export type Turn = TurnKey & { scope: KnowledgeScope; historyDependencies: VersionSource[] }
export type TurnMeta = {
  turnId: string
  scopeRevision: number
  baseId: string | null
  turnStatus: TurnStatus
  requestDigest?: string
  documentVersionIds?: string[]
  answerStatus?: string
}
type Stored = { metadata: string | null; role: string }

// 重发时客户端时间会改变，只有原消息和发送设置决定两次请求是否相同。
export function fingerprint({ message, model, scopeRevision = 0, reasoningEffort, userTools }: ChatInput) {
  const request = { message, model, scopeRevision, reasoningEffort, userTools }
  return createHash('sha256').update(JSON.stringify(request)).digest('hex')
}

export function repeatStatus(previous: TurnMeta | undefined, digest: string) {
  if (!previous) return
  if (!previous.turnStatus || previous.requestDigest !== digest) throw new HttpError(409, '本次消息与已保存内容不一致')
  return previous.turnStatus
}

export function transition(current: TurnStatus, requested: TurnStatus) {
  return current === 'processing' ? requested : current
}

async function userRecord(q: Query, { userId, id, turnId }: TurnKey, lock = true) {
  const [row] = await q<Stored>(
    `SELECT metadata,role FROM ai_message
    WHERE "userId"=$1 AND "conversationId"=$2 AND id=$3 AND "deletedAt" IS NULL
    AND EXISTS (SELECT 1 FROM ai_conversation c WHERE c."userId"=$1 AND c.id=$2 AND c."deletedAt" IS NULL)
    ${lock ? 'FOR UPDATE' : ''}`,
    [userId, id, turnId]
  )
  if (!row) return
  if (row.role !== 'user') missing()
  return JSON.parse(row.metadata ?? '{}') as TurnMeta
}

export async function recordedTurnStatus(key: TurnKey) {
  const record = await userRecord(sql, key, false)
  return record?.turnStatus ?? missing()
}

async function update(q: Query, key: TurnKey, meta: TurnMeta) {
  await q(
    'UPDATE ai_message SET metadata=$4,"updatedAt"=now() WHERE "userId"=$1 AND "conversationId"=$2 AND id=$3 AND "deletedAt" IS NULL',
    [key.userId, key.id, key.turnId, JSON.stringify(meta)]
  )
}

async function insert(q: Query, turn: Turn, message: UIMessage, metadata: object) {
  const inserted = await q(
    `INSERT INTO ai_message (id,"userId","conversationId",role,parts,metadata,"createdAt","updatedAt")
    VALUES ($1,$2,$3,$4,$5,$6,now(),now()) ON CONFLICT(id) DO NOTHING RETURNING id`,
    [message.id, turn.userId, turn.id, message.role, JSON.stringify(message.parts), JSON.stringify(metadata)]
  )
  if (!inserted.length) throw new HttpError(409, '消息已存在，请刷新会话')
}

export function startTurn(turn: Turn, message: UIMessage, digest: string) {
  return transaction(async (q) => {
    await lockConversation(q, turn.userId, turn.id)
    const scope = await readScope(q, turn.userId, turn.id)
    checkRevision(scope, turn.scope.scopeRevision)
    const previous = await userRecord(q, turn)
    const status = repeatStatus(previous, digest)
    if (status) return status
    // 认领和停止都先锁住该会话。早到的停止随用户消息一起持久化，重发也不会恢复生成。
    const cancelled = await q(
      'DELETE FROM pending_turn_cancel WHERE "userId"=$1 AND "conversationId"=$2 AND "turnId"=$3 RETURNING "turnId"',
      [turn.userId, turn.id, turn.turnId]
    )
    await insert(q, turn, message, {
      turnId: turn.turnId,
      scopeRevision: scope.scopeRevision,
      baseId: scope.baseId,
      requestDigest: digest,
      turnStatus: cancelled.length ? 'cancelled' : 'processing'
    })
    return cancelled.length ? 'cancelled' : undefined
  })
}

export function cancelRecordedTurn(key: TurnKey) {
  const { userId, id, turnId } = key
  return transaction(async (q) => {
    await lockConversation(q, userId, id)
    const meta = await userRecord(q, key)
    if (!meta) {
      await q(
        'INSERT INTO pending_turn_cancel ("userId","conversationId","turnId") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [userId, id, turnId]
      )
      return 'cancelled'
    }
    if (!meta.turnStatus) missing()
    const status = transition(meta.turnStatus, 'cancelled')
    if (status !== meta.turnStatus) await update(q, key, { ...meta, turnStatus: status })
    return status
  })
}

// 只在检查时合并。写进新回复的版本清单始终只含本轮实际检索到的资料。
export function turnVersions(turn: Turn, documentVersionIds: string[]) {
  if (!documentVersionIds.length) return turn.historyDependencies
  return [...turn.historyDependencies, { baseId: turn.scope.baseId, documentVersionIds }]
}

export async function checkActive(turn: Turn, versions: string[]) {
  const state = await userRecord(sql, turn, false)
  if (!state || state.turnStatus !== 'processing') throw new HttpError(409, '本轮已停止')
  if (!(await availableVersions(sql, turn.userId, turnVersions(turn, versions))))
    throw new HttpError(404, '资料已删除，请重新提问')
}

export async function failRecordedTurn(turn: Turn) {
  await transaction(async (q) => {
    const meta = await userRecord(q, turn)
    if (meta?.turnStatus === 'processing') await update(q, turn, { ...meta, turnStatus: 'failed' })
  })
}

// 与取消共用同一行锁。轮次状态和回复在同一个事务内提交，不允许迟到的流复活已取消轮次。
export async function saveTurnReply(turn: Turn, { reply, metadata }: { reply: UIMessage; metadata: TurnMeta }) {
  const dependencies = turnVersions(turn, metadata.documentVersionIds ?? [])
  const invalid = await transaction(async (q) => {
    // 与发布、删除采用相同的账号锁顺序，避免在不同的表上交叉等待。
    if (dependencies.length) await lockImports(q, turn.userId)
    const valid = await availableVersions(q, turn.userId, dependencies, true)
    await lockConversation(q, turn.userId, turn.id)
    const previous = await userRecord(q, turn)
    if (!previous) missing()
    if (previous.turnStatus !== 'processing')
      throw new HttpError(409, previous.turnStatus === 'cancelled' ? '本轮已停止' : '本轮已结束，当前回复未保存')
    if (!valid) {
      await update(q, turn, { ...previous, turnStatus: 'failed' })
      return true
    }
    await insert(q, turn, reply, metadata)
    await update(q, turn, { ...previous, turnStatus: metadata.turnStatus })
    return false
  }).catch((error) => {
    if (error instanceof HttpError) throw error
    throw new HttpError(503, '回复未保存，刷新后将丢失，请先复制需要的内容')
  })
  // 在事务外报错，保留已提交的失败状态。
  if (invalid) throw new HttpError(409, '资料已失效，回复未保存')
}
