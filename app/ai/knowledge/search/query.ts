import 'server-only'
import { sql } from '@/lib/db'
import { ownedBases } from '../server/scope.ts'
import { embedQuery } from './embedding.ts'
import { indexProfile } from './profile.ts'
import { retrieve, type SearchServices, type SearchInput, type SourceHit } from './retrieval.ts'
import { HttpError, missing } from '@/lib/http'

// 两路取前 20 条和预览原文前，都必须限定到当前账号、所选库与已发布的版本。
const activeChunks = `
  FROM document_chunk c JOIN document_version v ON v.id=c."versionId"
  JOIN knowledge_document d ON d.id=v."documentId" AND d."userId"=v."userId" AND d."activeVersionId"=v.id
  JOIN knowledge_base b ON b.id=d."baseId" AND b."userId"=d."userId"
  WHERE b."userId"=$1 AND b.id=ANY($2::text[]) AND v.status='ready' AND v."indexProfile"=$3 AND c."indexProfile"=$3
    AND b."deletedAt" IS NULL AND d."deletedAt" IS NULL AND v."deletedAt" IS NULL AND v."cleanedAt" IS NULL
    AND c.embedding IS NOT NULL`

type RankedRow = Omit<SourceHit, 'vector' | 'vectorRank' | 'keywordRank'> & {
  embedding: string
  vectorRank: number | null
  keywordRank: number | null
}

const services: SearchServices = {
  async corpus(userId, baseIds) {
    if (!baseIds.length || baseIds.length > 3 || new Set(baseIds).size !== baseIds.length)
      throw new HttpError(400, '请选择一至三个知识库')
    await ownedBases(sql, userId, baseIds)
    const rows = await sql<{
      id: string
      name: string
      versionId: string
      totalChunks: number
      ready: boolean
      pending: boolean
    }>(
      `SELECT d.id,d.name,v.id AS "versionId",v."totalChunks",
        (v.status='ready' AND v."indexProfile"=$3 AND v."deletedAt" IS NULL AND v."cleanedAt" IS NULL) AS ready,
        (p.status IN ('pending','indexing') OR (p.status='uploading' AND GREATEST(p."leaseUntil",p."uploadUntil")>now())) AS pending
      FROM knowledge_document d JOIN knowledge_base b ON b.id=d."baseId" AND b."userId"=d."userId"
      LEFT JOIN document_version v ON v.id=d."activeVersionId" AND v."documentId"=d.id AND v."userId"=d."userId"
      LEFT JOIN document_version p ON p.id=d."pendingVersionId" AND p."documentId"=d.id AND p."userId"=d."userId" AND p."deletedAt" IS NULL
      WHERE d."userId"=$1 AND d."baseId"=ANY($2::text[]) AND b."deletedAt" IS NULL AND d."deletedAt" IS NULL
      ORDER BY d.id`,
      [userId, baseIds, indexProfile]
    )
    const documents = rows.filter((row) => row.ready)
    return {
      documents,
      status: documents.length
        ? 'ready'
        : !rows.length
          ? 'empty'
          : rows.some((row) => row.pending)
            ? 'indexing'
            : 'failed'
    }
  },
  embed: embedQuery,
  async candidates({ userId, baseIds, vector, terms, documentId }) {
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
      [userId, baseIds, indexProfile, JSON.stringify(vector), query, documentId ?? null]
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
}

export const searchKnowledge = (input: SearchInput) => retrieve(input, services)

const unavailable = { empty: '知识库暂无资料', indexing: '资料仍在处理中', failed: '资料处理失败，请先重试导入' }

export async function previewRetrieval(input: Pick<SearchInput, 'userId' | 'baseIds' | 'query' | 'requestId'>) {
  const result = await searchKnowledge(input)
  if (result.status !== 'ready') throw new HttpError(409, unavailable[result.status])
  if (result.clarification) throw new HttpError(409, result.clarification)

  // 比较可能先后查两份资料。返回原文前再次核对全部候选，包括最终未选用的片段。
  const { userId, baseIds } = input
  await ownedBases(sql, userId, baseIds)
  const chunkIds = result.preview.map((item) => item.chunkId)
  if (chunkIds.length) {
    const rows = await sql<{ id: string }>(`SELECT c.id ${activeChunks} AND c.id=ANY($4::text[])`, [
      userId,
      baseIds,
      indexProfile,
      chunkIds
    ])
    if (rows.length !== chunkIds.length) missing()
  }
  const items = result.preview.map((item) => ({ ...item, reason: item.selected ? '预计选用' : item.reason }))
  return { report: { ...result.report, items }, notice: result.notice }
}
