import 'server-only'
import { createHash } from 'node:crypto'
import type { UIMessage } from 'ai'
import { HttpError, missing } from '@/lib/http'
import type { KnowledgeScope } from '../knowledge/types.ts'
import { sql, transaction, type Query } from '@/lib/db'
import { lockImports, checkRevision, lockConversation, readScope } from '../knowledge/server/scope.ts'
import { availableVersions } from '../knowledge/server/citations.ts'

export type TurnStatus = 'processing' | 'completed' | 'cancelled' | 'failed'
export type TurnKey = { userId: string; id: string; turnId: string }
export type Turn = TurnKey & { scope: KnowledgeScope; dependencies?: string[] }
export type TurnMeta = {
  turnId: string
  scopeRevision: number
  knowledgeMode: KnowledgeScope['knowledgeMode']
  turnStatus: TurnStatus
  requestDigest?: string
  documentVersionIds?: string[]
  answerStatus?: string
}
type Stored = { metadata: string | null; role: string }
export function fingerprint(request: object) {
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

export async function recordedTurnStatus(key: TurnKey, q: Query = sql) {
  const record = await userRecord(q, key, false)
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

export function claimTurn(turn: Turn, message: UIMessage, digest: string, run = transaction) {
  return run(async (q) => {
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
      knowledgeMode: scope.knowledgeMode,
      requestDigest: digest,
      turnStatus: cancelled.length ? 'cancelled' : 'processing'
    })
    return cancelled.length ? 'cancelled' : undefined
  })
}

export async function cancelRecordedTurn(userId: string, id: string, turnId: string, run = transaction) {
  const key = { userId, id, turnId }
  return run(async (q) => {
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

export async function checkActive(turn: Turn, versions: string[], q: Query = sql) {
  const state = await userRecord(q, turn, false)
  if (!state || state.turnStatus !== 'processing') throw new HttpError(409, '本轮已停止')
  if (!(await availableVersions(q, turn.userId, turn.scope.baseIds, versions)))
    throw new HttpError(404, '资料已删除，请重新提问')
}

export async function failRecordedTurn(turn: Turn) {
  await transaction(async (q) => {
    const meta = await userRecord(q, turn)
    if (meta?.turnStatus === 'processing') await update(q, turn, { ...meta, turnStatus: 'failed' })
  })
}

// 与取消共用同一行锁。轮次状态和回复在同一个事务内提交，不允许迟到的流复活已取消轮次。
export function completeTurn(
  turn: Turn,
  reply: UIMessage,
  metadata: TurnMeta & Record<string, unknown>,
  run = transaction
) {
  return run(async (q) => {
    // 与发布、删除采用相同的账号锁顺序，避免在不同的表上交叉等待。
    const versions = turn.dependencies ?? metadata.documentVersionIds ?? []
    if (versions.length) await lockImports(q, turn.userId)
    const valid = await availableVersions(q, turn.userId, turn.scope.baseIds, versions, true)
    await lockConversation(q, turn.userId, turn.id)
    const previous = await userRecord(q, turn)
    if (!previous) missing()
    if (previous.turnStatus !== 'processing') return { written: false, turnStatus: previous.turnStatus }
    if (!valid) {
      await update(q, turn, { ...previous, turnStatus: 'failed' })
      return { written: false, turnStatus: 'failed' as const }
    }
    await insert(q, turn, reply, metadata)
    await update(q, turn, { ...previous, turnStatus: metadata.turnStatus })
    return { written: true, turnStatus: metadata.turnStatus }
  })
}
