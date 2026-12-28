import { sql, type Query } from '@/lib/db'
import { missing } from '@/lib/http'
import type { KnowledgeCitation, RetrievalItem, RetrievalReport } from '../types.ts'
import { createCitationTextMapper } from '../citation-text.ts'
import { passageText, type Evidence } from '../search/retrieval.ts'

// 模型可能跨多个 token 写完 [K1]，编号只对正文生效。
export function citationStream(evidence: Evidence[], webCount = 0) {
  const citedPages = new Set<number>()
  const citations: KnowledgeCitation[] = []
  let invalid = false
  const write = createCitationTextMapper((text) => {
    return text.replace(/(?:\[|〔|【)([KW]\d+)(?:\]|〕|】)|〔网?\d+〕/g, (_token, ref: string) => {
      if (ref?.startsWith('W') && /^W[1-6]$/.test(ref) && Number(ref.slice(1)) <= webCount) {
        const order = Number(ref.slice(1))
        citedPages.add(order)
        return '〔网' + order + '〕'
      }
      const source = evidence.find((s) => s.ref === ref)
      if (!source) {
        invalid = true
        return '〔来源未核实〕'
      }
      let record = citations.find((c) => c.ref === ref)
      if (!record) {
        const { documentId, versionId, chunkId, name, headingPath, page, paragraph } = source
        record = {
          ref,
          order: citations.length + 1,
          documentId,
          versionId,
          chunkId,
          name,
          headingPath,
          page,
          paragraph
        }
        citations.push(record)
      }
      return '〔' + record.order + '〕'
    })
  })
  return {
    write,
    citations,
    citedPages,
    get invalid() {
      return invalid
    }
  }
}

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

export async function availableVersions(q: Query, userId: string, baseIds: string[], ids: string[], lock = false) {
  if (!ids.length) return true
  const versions = await q<{ id: string }>(
    'SELECT v.id FROM document_version v ' +
      liveVersions +
      ' AND b.id=ANY($2::text[]) AND v.id=ANY($3::text[])' +
      (lock ? ' FOR SHARE OF b,d,v' : ''),
    [userId, baseIds, ids]
  )
  return new Set(ids).size === versions.length
}

// 数据库存不可变 ID。回放时按账号批量补标题，失效时保留原回答及编号。
export async function restoreCitations(
  q: Query,
  userId: string,
  messages: { role: string; metadata: string | null }[]
) {
  const refs = new Map<string, (KnowledgeCitation | RetrievalItem)[]>()
  const updates = []
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.metadata) continue
    const metadata = JSON.parse(message.metadata)
    if (!['strict', 'mixed'].includes(metadata?.knowledgeMode) || !Array.isArray(metadata.citations)) continue
    const candidates = Array.isArray(metadata.retrieval?.items) ? metadata.retrieval.items : []
    for (const ref of [...metadata.citations, ...candidates] as (KnowledgeCitation | RetrievalItem)[]) {
      const entries = refs.get(ref.chunkId) ?? []
      entries.push(ref)
      refs.set(ref.chunkId, entries)
    }
    updates.push({ message, metadata })
  }
  if (!refs.size) return
  const rows = await q<Omit<KnowledgeCitation, 'order' | 'ref'>>(
    `
    SELECT v.name,c."headingPath",c.page,c.paragraph,c.id AS "chunkId",d.id AS "documentId",v.id AS "versionId"
    FROM document_chunk c JOIN document_version v ON v.id=c."versionId" ${liveVersions}
    AND c.id=ANY($2::text[])`,
    [userId, [...refs.keys()]]
  )
  const labels = new Map(rows.map((row) => [row.chunkId, row]))
  for (const [id, entries] of refs)
    for (const ref of entries) {
      const label = labels.get(id)
      const found = label && label.documentId === ref.documentId && label.versionId === ref.versionId
      ref.name = found ? label.name : '来源不可用'
      ref.headingPath = found ? label.headingPath : ''
      ref.page = found ? (label.page ?? undefined) : undefined
      ref.paragraph = found ? (label.paragraph ?? undefined) : undefined
    }
  for (const { message, metadata } of updates) message.metadata = JSON.stringify(metadata)
}

export function readCitation(userId: string, messageId: string, ref: string, q: Query = sql) {
  return excerpt(q, userId, messageId, { ref })
}
export function readCandidate(userId: string, messageId: string, chunkId: string, q: Query = sql) {
  return excerpt(q, userId, messageId, { chunkId })
}
async function excerpt(q: Query, userId: string, messageId: string, target: { ref: string } | { chunkId: string }) {
  if ('ref' in target ? !/^K[1-5]$/.test(target.ref) : !/^[\w-]{1,128}$/.test(target.chunkId)) missing()
  const [message] = await q<{ metadata: string }>(
    `
    SELECT m.metadata FROM ai_message m JOIN ai_conversation c ON c.id=m."conversationId" AND c."userId"=m."userId"
    WHERE m.id=$1 AND m."userId"=$2 AND m.role='assistant' AND m."deletedAt" IS NULL AND c."deletedAt" IS NULL `,
    [messageId, userId]
  )
  if (!message) missing()
  const meta = JSON.parse(message.metadata ?? '{}')
  if (!['strict', 'mixed'].includes(meta?.knowledgeMode) || meta.turnStatus !== 'completed') missing()
  const citation =
    'ref' in target
      ? meta.answerStatus === 'answered' &&
        Array.isArray(meta.citations) &&
        meta.citations.find((c: KnowledgeCitation) => c.ref === target.ref)
      : Array.isArray(meta.retrieval?.items) &&
        meta.retrieval.items.find((c: RetrievalItem) => c.chunkId === target.chunkId)
  if (!citation) missing()
  const [source] = await q<{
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
    AND d.id=$2 AND v.id=$3 AND c.id=$4
    AND EXISTS(SELECT 1 FROM ai_message m JOIN ai_conversation a ON a.id=m."conversationId" AND a."userId"=$1
      WHERE m.id=$5 AND m."userId"=$1 AND m.role='assistant' AND m."deletedAt" IS NULL AND a."deletedAt" IS NULL
        AND m.metadata=$6)`,
    [userId, citation.documentId, citation.versionId, citation.chunkId, messageId, message.metadata]
  )
  if (!source) missing()
  const { tableHeader, ...excerpt } = source
  return { ...excerpt, text: passageText({ text: source.text, tableHeader }) }
}
