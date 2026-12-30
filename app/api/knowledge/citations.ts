import 'server-only'
import { sql, type Query } from '@/lib/db'
import { missing } from '@/lib/http'
import type { ChatMetadata, ClientMessage } from '@/app/ai/context/chat-state'
import type { KnowledgeCitation, RetrievalReport } from '@/app/ai/knowledge/types'
import { versionIds, versionsMatch, type VersionSource } from '@/app/api/knowledge/versions'
import { passageText } from '@/app/api/knowledge/search/retrieval'

export function citationIds(citations: KnowledgeCitation[]) {
  return citations.map(({ ref, order, documentId, versionId, chunkId }) => ({
    ref,
    order,
    documentId,
    versionId,
    chunkId
  }))
}

// 保存当轮排名和 ID。标签回放时复核归属，原文只在点击后读取。
export function storedReport(report: RetrievalReport) {
  return {
    ...report,
    items: report.items.map(({ documentId, versionId, chunkId, ref, score, keywordScore, selected, reason }) => ({
      documentId,
      versionId,
      chunkId,
      ref,
      score,
      keywordScore,
      selected,
      reason
    }))
  }
}

const liveVersions = `
  JOIN knowledge_document d ON d.id=v."documentId" AND d."userId"=v."userId"
  JOIN knowledge_base b ON b.id=d."baseId" AND b."userId"=d."userId"
  WHERE v."userId"=$1 AND v."deletedAt" IS NULL AND v."cleanedAt" IS NULL
  AND d."deletedAt" IS NULL AND b."deletedAt" IS NULL
  AND ((v.status='ready' AND d."activeVersionId"=v.id) OR
       (v.status='superseded' AND (v."purgeAt" IS NULL OR v."purgeAt">now())))`

export async function availableVersions(q: Query, userId: string, sources: VersionSource[], lock = false) {
  const ids = versionIds(sources)
  if (!ids.length) return true
  const versions = await q<{ id: string; baseId: string }>(
    'SELECT v.id,d."baseId" FROM document_version v ' +
      liveVersions +
      ' AND v.id=ANY($2::text[])' +
      (lock ? ' FOR SHARE OF b,d,v' : ''),
    [userId, ids]
  )
  const owners = new Map(versions.map((row) => [row.id, row.baseId]))
  return sources.every((source) => versionsMatch(source, owners))
}

// 数据库存不可变 ID。回放时按账号批量补标题，失效时保留原回答及编号。
export async function restoreCitations(userId: string, messages: ClientMessage[]) {
  const refs = messages.flatMap(({ role, metadata }) => {
    const { baseId, turnStatus, answerStatus, citations, retrieval } = metadata
    if (role !== 'assistant' || !baseId || turnStatus !== 'completed') return []
    const cited = answerStatus === 'answered' ? (citations ?? []) : []
    return [...cited, ...(retrieval?.items ?? [])].map((ref) => ({ baseId, ref }))
  })
  if (!refs.length) return
  const chunkIds = new Set(refs.map(({ ref }) => ref.chunkId))
  const rows = await sql<Omit<KnowledgeCitation, 'order' | 'ref'> & { baseId: string }>(
    `
    SELECT v.name,c."headingPath",c.page,c.paragraph,c.id AS "chunkId",d.id AS "documentId",v.id AS "versionId",d."baseId"
    FROM document_chunk c JOIN document_version v ON v.id=c."versionId" ${liveVersions}
    AND c.id=ANY($2::text[])`,
    [userId, [...chunkIds]]
  )
  const labels = new Map(rows.map((row) => [row.chunkId, row]))
  for (const { baseId, ref } of refs) {
    const label = labels.get(ref.chunkId)
    const found = label?.baseId === baseId && label.documentId === ref.documentId && label.versionId === ref.versionId
    ref.name = found ? label.name : '来源不可用'
    ref.headingPath = found ? label.headingPath : ''
    ref.page = found ? (label.page ?? undefined) : undefined
    ref.paragraph = found ? (label.paragraph ?? undefined) : undefined
  }
}

export async function readExcerpt(userId: string, messageId: string, target: { ref: string } | { chunkId: string }) {
  if ('ref' in target ? !/^K[1-9]\d*$/.test(target.ref) : !/^[\w-]{1,128}$/.test(target.chunkId)) missing()
  const [message] = await sql<{ metadata: string }>(
    `
    SELECT m.metadata FROM ai_message m JOIN ai_conversation c ON c.id=m."conversationId" AND c."userId"=m."userId"
    WHERE m.id=$1 AND m."userId"=$2 AND m.role='assistant' AND m."deletedAt" IS NULL AND c."deletedAt" IS NULL `,
    [messageId, userId]
  )
  if (!message) missing()
  const meta: ChatMetadata = JSON.parse(message.metadata ?? '{}')
  if (!meta?.baseId || meta.turnStatus !== 'completed') missing()
  const citation =
    'ref' in target
      ? meta.answerStatus === 'answered' && meta.citations?.find((c) => c.ref === target.ref)
      : meta.retrieval?.items.find((c) => c.chunkId === target.chunkId)
  if (!citation) missing()
  // 打开原文时再次确认原消息仍在，且文档、版本和段落属于当时的库。
  const [source] = await sql<{
    text: string
    tableHeader?: string | null
    name: string
    headingPath: string
    page: number | null
    paragraph: number | null
    outdated: boolean
  }>(
    `
    SELECT c.text,c."tableHeader",v.name,c."headingPath",c.page,c.paragraph,(v.id IS DISTINCT FROM d."activeVersionId") AS outdated
    FROM document_chunk c JOIN document_version v ON v.id=c."versionId" ${liveVersions}
    AND d.id=$2 AND v.id=$3 AND c.id=$4 AND b.id=$7
    AND EXISTS(SELECT 1 FROM ai_message m JOIN ai_conversation a ON a.id=m."conversationId" AND a."userId"=$1
      WHERE m.id=$5 AND m."userId"=$1 AND m.role='assistant' AND m."deletedAt" IS NULL AND a."deletedAt" IS NULL
        AND m.metadata=$6)`,
    [userId, citation.documentId, citation.versionId, citation.chunkId, messageId, message.metadata, meta.baseId]
  )
  if (!source) missing()
  const { tableHeader, ...excerpt } = source
  return { ...excerpt, text: passageText({ text: source.text, tableHeader }) }
}
