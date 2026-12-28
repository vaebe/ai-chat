import 'server-only'
import { createHash } from 'node:crypto'
import type { UIMessage } from 'ai'
import { sql, transaction, type Query } from '@/lib/db'
import { lockImports, lockConversation, readScope } from '../knowledge/server/scope.ts'
import { sameScopeHistory } from './context.ts'
import type { Turn, TurnMeta } from './turns.ts'
import type { KnowledgeCitation } from '../knowledge/types.ts'

type Pair = [UIMessage, UIMessage]
type SummaryKey = { turn: Turn; throughId: string; sourceKey: string; versionIds: string[] }
export type HistoryStore = {
  active: (turn: Turn, ids: string[]) => Promise<string[]>
  read: (key: SummaryKey) => Promise<string | undefined>
  save: (key: SummaryKey, content: string) => Promise<void>
}

async function activeVersions(q: Query, turn: Turn, ids: string[]) {
  if (!ids.length) return []
  const rows = await q<{ id: string }>(
    `
    SELECT v.id FROM document_version v
    JOIN knowledge_document d ON v."documentId"=d.id AND v."userId"=d."userId" AND d."activeVersionId"=v.id
    JOIN knowledge_base b ON b.id=d."baseId" AND b."userId"=d."userId"
    WHERE v."userId"=$1 AND b.id=ANY($2::text[]) AND v.id=ANY($3::text[]) AND v.status='ready'
      AND v."deletedAt" IS NULL AND d."deletedAt" IS NULL AND b."deletedAt" IS NULL`,
    [turn.userId, turn.scope.baseIds, ids]
  )
  return rows.map((row) => row.id)
}
const store: HistoryStore = {
  active: (turn, ids) => activeVersions(sql, turn, ids),
  async read({ turn, throughId, sourceKey, versionIds }) {
    const [row] = await sql<{ content: string }>(
      `
      SELECT content FROM conversation_summary WHERE "userId"=$1 AND "conversationId"=$2
      AND "scopeRevision"=$3 AND "throughId"=$4 AND "sourceKey"=$5 AND "versionIds"=$6::text[]`,
      [turn.userId, turn.id, turn.scope.scopeRevision, throughId, sourceKey, versionIds]
    )
    return row?.content
  },
  async save({ turn, throughId, sourceKey, versionIds }, content) {
    await transaction(async (q) => {
      await lockImports(q, turn.userId)
      if ((await activeVersions(q, turn, versionIds)).length !== versionIds.length) return
      await lockConversation(q, turn.userId, turn.id)
      const current = await readScope(q, turn.userId, turn.id)
      if (current.needsReselection || current.scopeRevision !== turn.scope.scopeRevision) return
      await q(
        `INSERT INTO conversation_summary
        ("userId","conversationId","scopeRevision","throughId","sourceKey","versionIds",content)
        SELECT $1,$2,$3,m.id,$5,$6::text[],$7 FROM ai_message m
        WHERE m."userId"=$1 AND m."conversationId"=$2 AND m.id=$4 AND m.role='assistant' AND m."deletedAt" IS NULL
        ON CONFLICT ("conversationId") DO UPDATE SET "scopeRevision"=$3,"throughId"=$4,
        "sourceKey"=$5,"versionIds"=$6::text[],content=$7,"updatedAt"=now() WHERE conversation_summary."userId"=$1`,
        [turn.userId, turn.id, turn.scope.scopeRevision, throughId, sourceKey, versionIds, content]
      )
    })
  }
}
function meta(pair: Pair) {
  return pair[1].metadata as TurnMeta & { citations?: KnowledgeCitation[] }
}
function versionsOf(pairs: Pair[]) {
  return [...new Set(pairs.flatMap((pair) => meta(pair).documentVersionIds ?? []))].sort()
}
function subject(pair: Pair) {
  const text = pair[0].parts
    .filter((part) => part.type === 'text')
    .map((p) => p.text)
    .join('\n')
  const titles = [...new Set((meta(pair).citations ?? []).map((c) => c.name).filter(Boolean))]
  return { text, titles: titles.slice(0, 3).map((t) => t.slice(0, 120)) }
}

// 摘要按三个已完成轮次一组更新，覆盖最近的早期话题。只摘取用户问题和已验证的标题，不复述旧答案。
export async function conversationContext(turn: Turn, history: UIMessage[], services: HistoryStore = store) {
  const all = sameScopeHistory(history, turn.scope).filter((pair) => meta(pair)?.answerStatus === 'answered')
  const ids = versionsOf(all)
  const live = new Set(ids.length ? await services.active(turn, ids).catch(() => []) : [])
  const pairs = all.filter((pair) => (meta(pair).documentVersionIds ?? []).every((id) => live.has(id)))
  const previous = pairs.length ? subject(pairs.at(-1)!) : undefined
  const recent = { previous, history: pairs.slice(-3).flat(), summary: '', versionIds: versionsOf(pairs.slice(-3)) }
  if (pairs.length < 6) return recent
  const end = Math.floor((pairs.length - 3) / 3) * 3
  const covered = pairs.slice(Math.max(0, end - 9), end)
  const key = {
    turn,
    throughId: covered.at(-1)![1].id,
    versionIds: versionsOf(covered),
    sourceKey: createHash('sha256')
      .update(JSON.stringify(covered.map(([u, a]) => [u.id, a.id])))
      .digest('hex')
  }
  try {
    const cached = await services.read(key)
    const summary =
      cached ??
      covered
        .map((pair) => {
          const { text, titles } = subject(pair)
          return [text.replace(/\s+/g, ' ').slice(0, 90), titles[0]?.slice(0, 40)].filter(Boolean).join(' · ')
        })
        .join('\n')
    if (!cached) await services.save(key, summary)
    return {
      previous,
      history: pairs.slice(end).flat(),
      summary,
      versionIds: versionsOf([...covered, ...pairs.slice(end)])
    }
  } catch {
    return recent
  }
}
