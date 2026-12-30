import 'server-only'
import { sql } from '@/lib/db'
import { missing } from '@/lib/http'
import { importPaused } from '@/app/api/knowledge/versions'
import { withRateLimitRetry, type RateLimitRetryOptions } from '@/lib/rate-limit'
import { embedQuery, type QueryGuard } from './embedding.ts'
import { indexProfile } from './profile.ts'
import {
  buildSearchReport,
  emptySearch,
  prepareSearch,
  rankPassages,
  type SearchDocument,
  type SearchResult,
  type SourceHit
} from './retrieval.ts'

type SearchInput = {
  userId: string
  baseId: string
  query: string
  requestId: string
  guard?: QueryGuard
  retry?: RateLimitRetryOptions
  budget?: number
}

export async function searchKnowledge(input: SearchInput): Promise<SearchResult> {
  const startedAt = Date.now()
  const { userId, baseId, query, requestId, guard, budget } = input
  const { documents, status } = await readDocuments(userId, baseId)
  const empty = (reason?: string) => emptySearch(status, reason, Date.now() - startedAt)
  if (status !== 'ready') return empty()

  const search = prepareSearch(query.trim(), documents)
  if (search.clarification !== undefined) return empty(search.clarification)

  // 比较时分别取候选，避免一份文档挤掉另一份。两份共用同一个问题向量。
  const retry = input.retry ?? { maxRetries: 0 }
  const signal = guard?.signal ?? retry.signal
  const vector = await withRateLimitRetry(() => embedQuery(userId, search.question, requestId, { ...guard, signal }), {
    ...retry,
    signal
  })
  signal?.throwIfAborted()
  const { terms, targetIds } = search
  const hits = targetIds
    ? (await Promise.all(targetIds.map((id) => findCandidates(input, vector, terms, id)))).flat()
    : await findCandidates(input, vector, terms)
  const ranked = rankPassages(hits, { targetIds, budget })
  return buildSearchReport(ranked, documents, targetIds, Date.now() - startedAt)
}

type DocumentRow = (SearchDocument | { id: string | null; versionId: null }) & { pending: boolean; paused: boolean }

export function documentStatus(rows: DocumentRow[]): SearchResult['status'] {
  if (!rows.length) missing()
  if (rows.some((row) => row.versionId !== null)) return 'ready'
  if (rows.some((row) => row.pending && !row.paused)) return 'indexing'
  if (rows.some((row) => row.paused)) return 'paused'
  return rows[0].id ? 'failed' : 'empty'
}

async function readDocuments(userId: string, baseId: string) {
  // 从库开始左连接，区分空库（文档 ID 为空）与无权访问的库（没有行）。
  const rows = await sql<DocumentRow>(
    `SELECT d.id,v.name,v.id AS "versionId",v."totalChunks",p.id IS NOT NULL AS pending,
      COALESCE(p.status='pending' AND p."errorCode"=$4, false) AS paused
    FROM knowledge_base b
    LEFT JOIN knowledge_document d ON d."baseId"=b.id AND d."userId"=b."userId" AND d."deletedAt" IS NULL
    LEFT JOIN document_version v ON v.id=d."activeVersionId" AND v."documentId"=d.id AND v."userId"=d."userId"
      AND v.status='ready' AND v."indexProfile"=$3 AND v."deletedAt" IS NULL AND v."cleanedAt" IS NULL
    LEFT JOIN document_version p ON p.id=d."pendingVersionId" AND p."documentId"=d.id AND p."userId"=d."userId"
      AND p."deletedAt" IS NULL AND (p.status IN ('pending','indexing')
        OR (p.status='uploading' AND GREATEST(p."leaseUntil",p."uploadUntil")>now()))
    WHERE b."userId"=$1 AND b.id=$2 AND b."deletedAt" IS NULL ORDER BY d.id`,
    [userId, baseId, indexProfile, importPaused]
  )
  const documents: SearchDocument[] = []
  for (const row of rows) {
    if (row.versionId !== null) documents.push(row)
  }
  return { documents, status: documentStatus(rows) }
}

// 两路取前 20 条和预览原文前，都必须限定到当前账号、所选库与已发布的版本。
const activeChunks = `
  FROM document_chunk c JOIN document_version v ON v.id=c."versionId"
  JOIN knowledge_document d ON d.id=v."documentId" AND d."userId"=v."userId" AND d."activeVersionId"=v.id
  JOIN knowledge_base b ON b.id=d."baseId" AND b."userId"=d."userId"
  WHERE b."userId"=$1 AND b.id=$2 AND v.status='ready' AND v."indexProfile"=$3 AND c."indexProfile"=$3
    AND b."deletedAt" IS NULL AND d."deletedAt" IS NULL AND v."deletedAt" IS NULL AND v."cleanedAt" IS NULL
    AND c.embedding IS NOT NULL`

type RankedRow = Omit<SourceHit, 'vector' | 'vectorRank' | 'keywordRank'> & {
  embedding: string
  vectorRank: number | null
  keywordRank: number | null
}

async function findCandidates(
  { userId, baseId }: SearchInput,
  vector: number[],
  terms: string[],
  documentId?: string
): Promise<SourceHit[]> {
  // 仅对分词后的单词做 OR，用户问题里的运算符不会改变查询结构。
  const query = terms.map((term) => '"' + term.replaceAll('"', '') + '"').join(' OR ')
  const scope = activeChunks + ' AND ($6::text IS NULL OR d.id=$6)'
  // 关键词先用 @@ 筛选，让 PostgreSQL 可以利用 GIN。
  const rows = await sql<RankedRow>(
    `WITH semantic AS (
      SELECT c.id,row_number() OVER (ORDER BY c.embedding <=> $4::vector,c.id)::int AS rank
      ${scope} ORDER BY c.embedding <=> $4::vector,c.id LIMIT 20
    ), lexical AS (
      SELECT c.id,row_number() OVER (ORDER BY ts_rank_cd(c.keywords,websearch_to_tsquery('simple',$5)) DESC,c.id)::int AS rank
      ${scope} AND c.keywords @@ websearch_to_tsquery('simple',$5)
      ORDER BY ts_rank_cd(c.keywords,websearch_to_tsquery('simple',$5)) DESC,c.id LIMIT 20
    )
    SELECT c.id AS "chunkId",c.ordinal,v."documentId",v.id AS "versionId",v.name,c.text,c."tableHeader",c."headingPath",c.page,c.paragraph,
      c.embedding::text AS embedding,1-(c.embedding <=> $4::vector) AS score,
      COALESCE(ts_rank_cd(c.keywords,websearch_to_tsquery('simple',$5)),0) AS "keywordScore",
      s.rank AS "vectorRank",l.rank AS "keywordRank"
    FROM semantic s FULL JOIN lexical l ON s.id=l.id
    JOIN document_chunk c ON c.id=COALESCE(s.id,l.id) JOIN document_version v ON v.id=c."versionId"
    ORDER BY least(s.rank,l.rank),c.id`,
    [userId, baseId, indexProfile, JSON.stringify(vector), query, documentId ?? null]
  )
  return rows.map(({ embedding, vectorRank, keywordRank, ...row }) => ({
    ...row,
    page: row.page ?? undefined,
    paragraph: row.paragraph ?? undefined,
    vector: JSON.parse(embedding),
    vectorRank: vectorRank ?? undefined,
    keywordRank: keywordRank ?? undefined
  }))
}

// 两份文档的查询可能先后结束。返回原文前重新核对全部候选，包括未被选用的片段。
export async function checkPreview(userId: string, baseId: string, preview: SearchResult['preview']) {
  if (!preview.length) return
  const chunkIds = preview.map((item) => item.chunkId)
  const rows = await sql(`SELECT c.id ${activeChunks} AND c.id=ANY($4::text[])`, [
    userId,
    baseId,
    indexProfile,
    chunkIds
  ])
  if (rows.length !== chunkIds.length) missing()
}
