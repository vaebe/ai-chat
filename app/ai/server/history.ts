import 'server-only'
import { createHash } from 'node:crypto'
import type { UIMessage } from 'ai'
import { sql, transaction } from '@/lib/db'
import { lockImports, lockConversation, readScope } from '@/app/ai/knowledge/server/scope'
import { activeVersions, citationTitles, type CitationRef } from '@/app/ai/knowledge/server/versions'
import type { Turn, TurnMeta } from '@/app/api/chat/turns'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'

type Pair = [UIMessage, UIMessage]
type SummaryKey = { turn: Turn; throughId: string; sourceKey: string; versionIds: string[] }
export type HistoryStore = {
  active: (turn: Turn, ids: string[]) => Promise<string[]>
  titles: (turn: Turn, refs: CitationRef[]) => Promise<Map<CitationRef, string>>
  read: (key: SummaryKey) => Promise<string | undefined>
  save: (key: SummaryKey, content: string) => Promise<void>
}

export function sameScopeHistory(history: UIMessage[], scope: KnowledgeScope) {
  const users = new Map<string, UIMessage>()
  const pairs: Pair[] = []
  let last: string | undefined
  for (const message of history) {
    const meta = message.metadata as Partial<TurnMeta> | undefined
    if ((meta?.scopeRevision ?? 0) !== scope.scopeRevision || (meta?.knowledgeMode ?? 'off') !== scope.knowledgeMode)
      continue
    // 只有旧版普通聊天没有轮次标识。选库问答须明确配对且双方都已完成。
    if (scope.knowledgeMode !== 'off' && (!meta?.turnId || meta.turnStatus !== 'completed')) continue
    if ((meta?.turnStatus && meta.turnStatus !== 'completed') || meta?.answerStatus === 'partial') continue
    if (message.role === 'user') {
      if (meta?.turnId && meta.turnId !== message.id) continue
      users.set(message.id, message)
      last = message.id
    } else if (message.role === 'assistant') {
      const id = meta?.turnId ?? last
      if (!id || !users.has(id)) continue
      pairs.push([users.get(id)!, message])
      users.delete(id)
    }
  }
  return pairs
}

const store: HistoryStore = {
  active: (turn, ids) => activeVersions(sql, turn.userId, turn.scope.baseIds, ids),
  titles: (turn, refs) => citationTitles(sql, turn.userId, turn.scope.baseIds, refs),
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
      if ((await activeVersions(q, turn.userId, turn.scope.baseIds, versionIds)).length !== versionIds.length) return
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
  return pair[1].metadata as TurnMeta & { citations?: CitationRef[] }
}
function versionsOf(pairs: Pair[]) {
  return [...new Set(pairs.flatMap((pair) => meta(pair).documentVersionIds ?? []))].sort()
}
async function subjects(turn: Turn, pairs: Pair[], services: HistoryStore) {
  const refs = pairs.flatMap((pair) => {
    const { citations, documentVersionIds } = meta(pair)
    return (citations ?? []).filter((ref) => documentVersionIds?.includes(ref.versionId))
  })
  const verified = refs.length ? await services.titles(turn, refs) : new Map<CitationRef, string>()
  return pairs.map((pair) => {
    const text = pair[0].parts
      .filter((part) => part.type === 'text')
      .map((p) => p.text)
      .join('\n')
    const titles = [...new Set((meta(pair).citations ?? []).flatMap((ref) => verified.get(ref) ?? []))]
    return { text, titles: titles.slice(0, 3).map((t) => t.slice(0, 120)) }
  })
}

// 摘要按三个已完成轮次一组更新，覆盖最近的早期话题。只摘取用户问题和已验证的标题，不复述旧答案。
export async function conversationContext(turn: Turn, history: UIMessage[], services: HistoryStore = store) {
  const all = sameScopeHistory(history, turn.scope).filter((pair) => meta(pair)?.answerStatus === 'answered')
  const ids = versionsOf(all)
  const live = new Set(ids.length ? await services.active(turn, ids).catch(() => []) : [])
  const pairs = all.filter((pair) => (meta(pair).documentVersionIds ?? []).every((id) => live.has(id)))
  const [previous] = await subjects(turn, pairs.slice(-1), services).catch(() => [])
  const recent = { previous, history: pairs.slice(-3).flat(), summary: '', versionIds: versionsOf(pairs.slice(-3)) }
  if (pairs.length < 6) return recent
  const end = Math.floor((pairs.length - 3) / 3) * 3
  const covered = pairs.slice(Math.max(0, end - 9), end)
  const key = {
    turn,
    throughId: covered.at(-1)![1].id,
    versionIds: versionsOf(covered),
    sourceKey: createHash('sha256')
      .update(
        JSON.stringify(covered.map((pair) => [pair[0].id, pair[1].id, meta(pair).citations?.map((ref) => ref.chunkId)]))
      )
      .digest('hex')
  }
  try {
    const cached = await services.read(key)
    const summary =
      cached ??
      (await subjects(turn, covered, services))
        .map(({ text, titles }) => {
          return [text.replace(/\s+/g, ' ').slice(0, 90), ...titles.map((title) => title.slice(0, 40))]
            .filter(Boolean)
            .join(' · ')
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
