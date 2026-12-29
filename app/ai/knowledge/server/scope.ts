import { z } from 'zod'
import type { Query } from '@/lib/db'
import { HttpError, missing } from '@/lib/http'
import type { KnowledgeScope } from '../types.ts'

export const scopeInput = z
  .object({
    baseIds: z.array(z.string().trim().min(1).max(128)).max(3).default([]),
    knowledgeMode: z.enum(['off', 'strict', 'mixed']).default('off')
  })
  .refine(
    ({ baseIds, knowledgeMode }) =>
      new Set(baseIds).size === baseIds.length && (knowledgeMode === 'off') === (baseIds.length === 0)
  )

export const emptyScope = (): KnowledgeScope => ({
  baseIds: [],
  bases: [],
  knowledgeMode: 'off',
  scopeRevision: 0,
  needsReselection: false
})
export function checkRevision(scope: KnowledgeScope, revision?: number) {
  if (
    scope.needsReselection ||
    (revision ?? 0) !== scope.scopeRevision ||
    (revision === undefined && scope.knowledgeMode !== 'off')
  ) {
    throw new HttpError(409, '会话范围已更新，请确认后重发')
  }
}

// 同一账号的查重、批次写入、发布和删除串行，避免两个请求都拿到最后一个处理名额。
export async function lockImports(q: Query, userId: string) {
  await q('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['documents:' + userId])
}

export async function ownedBases(q: Query, userId: string, ids: string[]) {
  if (!ids.length) return []
  const bases = await q<{ id: string; name: string }>(
    'SELECT id,name FROM knowledge_base WHERE "userId"=$1 AND id=ANY($2::text[]) AND "deletedAt" IS NULL ORDER BY id FOR SHARE',
    [userId, ids]
  )
  if (bases.length !== ids.length || !ids.every((id) => bases.some((b) => b.id === id))) missing()
  return bases
}

export async function lockConversation(q: Query, userId: string, id: string) {
  const rows = await q(
    'SELECT id FROM ai_conversation WHERE id=$1 AND "userId"=$2 AND "deletedAt" IS NULL FOR UPDATE',
    [id, userId]
  )
  if (!rows.length) missing()
}

export async function readScope(q: Query, userId: string, id: string): Promise<KnowledgeScope> {
  const [row] = await q<Omit<KnowledgeScope, 'baseIds'>>(
    `
    SELECT s."knowledgeMode",s."scopeRevision",s."needsReselection",
      COALESCE(json_agg(json_build_object('id',b.id,'name',b.name) ORDER BY b.id) FILTER (WHERE b.id IS NOT NULL),'[]') AS bases
    FROM conversation_scope s
    LEFT JOIN conversation_knowledge_base a ON (a."userId",a."conversationId")=(s."userId",s."conversationId")
    LEFT JOIN knowledge_base b ON b.id=a."baseId" AND b."userId"=s."userId" AND b."deletedAt" IS NULL
    WHERE s."userId"=$1 AND s."conversationId"=$2 GROUP BY s."conversationId"`,
    [userId, id]
  )
  if (!row) return emptyScope()
  return {
    ...row,
    baseIds: row.bases.map((b) => b.id),
    needsReselection: row.needsReselection || (row.knowledgeMode !== 'off' && !row.bases.length)
  }
}

export function nextScope(
  current: KnowledgeScope,
  selection: z.output<typeof scopeInput>,
  bases: KnowledgeScope['bases'],
  expectedRevision: number
): KnowledgeScope {
  if (current.scopeRevision !== expectedRevision) throw new HttpError(409, '会话范围已更新，请确认后重发')
  const { knowledgeMode, baseIds } = selection
  if (
    !current.needsReselection &&
    knowledgeMode === current.knowledgeMode &&
    baseIds.length === current.baseIds.length &&
    baseIds.every((id) => current.baseIds.includes(id))
  )
    return current
  return {
    knowledgeMode,
    baseIds: bases.map((b) => b.id),
    bases,
    scopeRevision: current.scopeRevision + 1,
    needsReselection: false
  }
}

// 创建或修改选库与会话写入同一事务内完成。先锁库再锁会话，和删除库的操作顺序一致。
export async function saveScope(
  q: Query,
  userId: string,
  id: string,
  selection: z.output<typeof scopeInput>,
  expectedRevision: number
) {
  const bases = await ownedBases(q, userId, selection.baseIds)
  await lockConversation(q, userId, id)
  const current = await readScope(q, userId, id)
  const next = nextScope(current, selection, bases, expectedRevision)
  if (next === current) return current
  await q('DELETE FROM conversation_summary WHERE "userId"=$1 AND "conversationId"=$2', [userId, id])
  await q(
    `INSERT INTO conversation_scope ("userId","conversationId","knowledgeMode","scopeRevision")
    VALUES ($1,$2,$3,$4) ON CONFLICT ("conversationId") DO UPDATE SET "knowledgeMode"=$3,
    "scopeRevision"=$4,"needsReselection"=false WHERE conversation_scope."userId"=$1`,
    [userId, id, next.knowledgeMode, next.scopeRevision]
  )
  await q('DELETE FROM conversation_knowledge_base WHERE "userId"=$1 AND "conversationId"=$2', [userId, id])
  if (next.baseIds.length)
    await q(
      `INSERT INTO conversation_knowledge_base ("userId","conversationId","baseId")
    SELECT $1,$2,unnest($3::text[])`,
      [userId, id, next.baseIds]
    )
  return next
}

export async function invalidateBase(q: Query, userId: string, baseId: string) {
  const ids = await q<{ id: string }>(
    `SELECT c.id FROM ai_conversation c JOIN conversation_knowledge_base a
    ON a."conversationId"=c.id AND a."userId"=c."userId"
    WHERE a."userId"=$1 AND a."baseId"=$2 ORDER BY c.id FOR UPDATE OF c`,
    [userId, baseId]
  )
  const conversationIds = ids.map((row) => row.id)
  await q(
    `UPDATE conversation_scope SET "scopeRevision"="scopeRevision"+1,"needsReselection"=true
    WHERE "userId"=$1 AND "conversationId"=ANY($2::text[])`,
    [userId, conversationIds]
  )
  await q('DELETE FROM conversation_summary WHERE "userId"=$1 AND "conversationId"=ANY($2::text[])', [
    userId,
    conversationIds
  ])
  await q('DELETE FROM conversation_knowledge_base WHERE "userId"=$1 AND "baseId"=$2', [userId, baseId])
}
