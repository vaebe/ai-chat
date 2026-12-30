import 'server-only'
import { createHash } from 'node:crypto'
import { convertToModelMessages, type UIMessage } from 'ai'
import type { AiMessage } from '@/app/ai/conversation'
import { loadMessageAttachments } from './attachments.ts'
import { sql, transaction } from '@/lib/db'
import { lockImports, lockConversation, readScope } from '@/app/api/_shared/conversation-knowledge'
import { activeVersions, citationTitles, versionIds, versionsMatch } from '@/app/api/knowledge/versions'
import { completedTurns, topicSummary, type CompletedTurn } from './conversations/rules.ts'
import { estimateMessageTokens, fitToolStep, historyWithin, summaryWithin } from './context.ts'
import type { Turn } from './turns.ts'

// 传入的是 readConversation 已按本人和当前会话筛过的记录。每条回复只和当时的库核对。
export async function prepareHistory(
  rows: AiMessage[],
  turn: Turn,
  current: UIMessage,
  budget: number,
  signal: AbortSignal
) {
  const pairs = completedTurns(rows)
  const ids = versionIds(pairs.map((pair) => pair.meta))
  const owners = await activeVersions(sql, turn.userId, ids)
  const eligible = pairs.filter(({ meta }) => versionsMatch(meta, owners))

  // 先按整轮估算，再下载留下的附件。当前问题的附件已经在保存提问前核验过。
  const questionTokens = estimateMessageTokens(current.parts)
  const previous = historyWithin(eligible, budget - questionTokens)
  const restored: UIMessage[] = []
  let missingHistoryFile = false
  for (const item of previous) {
    signal.throwIfAborted()
    const { message, missing } = await loadMessageAttachments(turn.userId, turn.id, item, 'history')
    restored.push(message)
    missingHistoryFile ||= missing
  }

  // SDK 会展开工具片段。按实际能送出的用户消息数确定最近问答，再用剩余空间补早期话题。
  const messages = fitToolStep(await convertToModelMessages([...restored, current]), budget)
  const recentCount = messages.filter((message) => message.role === 'user').length - 1
  const first = eligible.length - recentCount
  const earlier = eligible.slice(Math.max(0, first - 9), first)
  const inputTokens = estimateMessageTokens(messages)
  const summary = earlier.length && budget > inputTokens ? await earlierSummary(turn, earlier).catch(() => '') : ''
  const topics = summaryWithin(earlier, summary, budget - inputTokens)
  if (topics) messages.unshift(topics.message)
  const used = [...(topics?.covered ?? []), ...eligible.slice(first)]
  const dependencies = used.flatMap(({ meta: { baseId, documentVersionIds } }) =>
    documentVersionIds?.length ? [{ baseId, documentVersionIds }] : []
  )
  return { messages, dependencies, missingHistoryFile, questionTokens, summaryTokens: topics?.tokens ?? 0, inputTokens }
}

// 缓存只包含问题和确认过的标题。换库时即使已清空，也可以从原问答和当前有效的版本重算。
async function earlierSummary(turn: Turn, covered: CompletedTurn[]) {
  const { userId, id, scope } = turn
  const sources = covered.map(({ meta }) => meta)
  const ids = versionIds(sources)
  const throughId = covered.at(-1)!.assistant.id
  const sourceKey = createHash('sha256')
    .update(
      JSON.stringify(
        covered.map(({ user, assistant, meta }) => [
          user.id,
          assistant.id,
          meta.baseId,
          meta.documentVersionIds,
          meta.citations
        ])
      )
    )
    .digest('hex')
  const [cached] = await sql<{ content: string }>(
    `SELECT content FROM conversation_summary WHERE "userId"=$1 AND "conversationId"=$2
     AND "throughId"=$3 AND "sourceKey"=$4 AND "versionIds"=$5::text[]`,
    [userId, id, throughId, sourceKey, ids]
  )
  if (cached) return cached.content

  const content = topicSummary(covered, await citationTitles(sql, userId, sources))
  if (!content.trim()) return ''
  await transaction(async (q) => {
    if (ids.length) {
      await lockImports(q, userId)
      const owners = await activeVersions(q, userId, ids)
      if (!sources.every((source) => versionsMatch(source, owners))) return
    }
    await lockConversation(q, userId, id)
    const current = await readScope(q, userId, id)
    if (current.needsReselection || current.scopeRevision !== scope.scopeRevision) return
    await q(
      `INSERT INTO conversation_summary
      ("userId","conversationId","scopeRevision","throughId","sourceKey","versionIds",content)
      SELECT $1,$2,$3,m.id,$5,$6::text[],$7 FROM ai_message m
      WHERE m."userId"=$1 AND m."conversationId"=$2 AND m.id=$4 AND m.role='assistant' AND m."deletedAt" IS NULL
      ON CONFLICT ("conversationId") DO UPDATE SET "scopeRevision"=$3,"throughId"=$4,
      "sourceKey"=$5,"versionIds"=$6::text[],content=$7,"updatedAt"=now() WHERE conversation_summary."userId"=$1`,
      [userId, id, scope.scopeRevision, throughId, sourceKey, ids, content]
    )
  })
  return content
}
