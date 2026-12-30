import 'server-only'
import { z } from 'zod'
import type { Query } from '@/lib/db'
import { HttpError, missing } from '@/lib/http'
import { emptyScope, type KnowledgeScope } from '@/app/ai/knowledge/types'

export const scopeInput = z.strictObject({ baseId: z.string().trim().min(1).max(128).nullable() })

export function checkRevision(scope: KnowledgeScope, revision?: number) {
  if (scope.needsReselection || (revision ?? 0) !== scope.scopeRevision) {
    throw new HttpError(409, '会话范围已更新，请确认后重发')
  }
}

// 同一账号的查重、批次写入、发布和删除串行，避免两个请求都拿到最后一个处理名额。
export async function lockImports(q: Query, userId: string) {
  await q('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['documents:' + userId])
}

export async function lockConversation(q: Query, userId: string, id: string) {
  const rows = await q(
    'SELECT id FROM ai_conversation WHERE id=$1 AND "userId"=$2 AND "deletedAt" IS NULL FOR UPDATE',
    [id, userId]
  )
  if (!rows.length) missing()
}

export async function readScope(q: Query, userId: string, id: string): Promise<KnowledgeScope> {
  const [row] = await q<KnowledgeScope>(
    `
    SELECT b.id AS "baseId", b.name AS "baseName", s."scopeRevision",
      (s."needsReselection" OR (a."baseId" IS NOT NULL AND b.id IS NULL)) AS "needsReselection"
    FROM conversation_scope s
    LEFT JOIN conversation_knowledge_base a ON (a."userId",a."conversationId")=(s."userId",s."conversationId")
    LEFT JOIN knowledge_base b ON b.id=a."baseId" AND b."userId"=s."userId" AND b."deletedAt" IS NULL
    WHERE s."userId"=$1 AND s."conversationId"=$2`,
    [userId, id]
  )
  return row ?? emptyScope()
}

export function nextScope(
  current: KnowledgeScope,
  base: { id: string; name: string } | null,
  expectedRevision: number
): KnowledgeScope {
  if (current.scopeRevision !== expectedRevision) throw new HttpError(409, '会话范围已更新，请确认后重发')
  const baseId = base?.id ?? null
  if (!current.needsReselection && current.baseId === baseId) return current
  return {
    baseId,
    baseName: base?.name ?? null,
    scopeRevision: current.scopeRevision + 1,
    needsReselection: false
  }
}

// 创建或修改选库与会话写入同一事务内完成。先锁库再锁会话，和删除库的操作顺序一致。
export async function saveScope(q: Query, userId: string, id: string, baseId: string | null, expectedRevision: number) {
  const [base] = baseId
    ? await q<{ id: string; name: string }>(
        'SELECT id,name FROM knowledge_base WHERE "userId"=$1 AND id=$2 AND "deletedAt" IS NULL FOR SHARE',
        [userId, baseId]
      )
    : []
  await lockConversation(q, userId, id)
  const current = await readScope(q, userId, id)
  const next = nextScope(current, base ?? null, expectedRevision)
  if (baseId && !base) throw new HttpError(404, '所选知识库不可用，请重新选择或清空')
  if (next === current) return current
  await q('DELETE FROM conversation_summary WHERE "userId"=$1 AND "conversationId"=$2', [userId, id])
  await q(
    `INSERT INTO conversation_scope ("userId","conversationId","scopeRevision")
    VALUES ($1,$2,$3) ON CONFLICT ("conversationId") DO UPDATE SET
    "scopeRevision"=$3,"needsReselection"=false WHERE conversation_scope."userId"=$1`,
    [userId, id, next.scopeRevision]
  )
  if (baseId) {
    await q(
      `INSERT INTO conversation_knowledge_base ("userId","conversationId","baseId") VALUES ($1,$2,$3)
       ON CONFLICT ("conversationId") DO UPDATE SET "baseId"=$3 WHERE conversation_knowledge_base."userId"=$1`,
      [userId, id, baseId]
    )
  } else {
    await q('DELETE FROM conversation_knowledge_base WHERE "userId"=$1 AND "conversationId"=$2', [userId, id])
  }
  return next
}

export async function invalidateBase(q: Query, userId: string, baseId: string) {
  await q(
    `SELECT c.id FROM ai_conversation c JOIN conversation_knowledge_base a
    ON a."conversationId"=c.id AND a."userId"=c."userId"
    WHERE a."userId"=$1 AND a."baseId"=$2 ORDER BY c.id FOR UPDATE OF c`,
    [userId, baseId]
  )
  // 等待会话锁时用户可能已改选其他库。只标记当前仍关联、由这次删除解除关联的会话。
  const removed = await q<{ conversationId: string }>(
    'DELETE FROM conversation_knowledge_base WHERE "userId"=$1 AND "baseId"=$2 RETURNING "conversationId"',
    [userId, baseId]
  )
  const conversationIds = removed.map((row) => row.conversationId)
  if (!conversationIds.length) return
  await q(
    `UPDATE conversation_scope SET "scopeRevision"="scopeRevision"+1,"needsReselection"=true
    WHERE "userId"=$1 AND "conversationId"=ANY($2::text[])`,
    [userId, conversationIds]
  )
  await q('DELETE FROM conversation_summary WHERE "userId"=$1 AND "conversationId"=ANY($2::text[])', [
    userId,
    conversationIds
  ])
}
