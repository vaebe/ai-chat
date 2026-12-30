import { z } from 'zod'
import { requireUserId } from '@/lib/auth'
import { sql } from '@/lib/db'
import { HttpError, missing } from '@/lib/http'
import { sendError, sendJson } from '@/lib/response'
import { documentChunks } from '@/app/ai/knowledge/import/limits'
import type { Chunk } from '@/app/ai/knowledge/import/split'
import type { ChunkPage } from '@/app/ai/knowledge/types'
import { id } from '@/app/ai/knowledge/server/versions'
import { knowledgeError } from '@/app/api/knowledge/response'

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireUserId()
    const versionId = id.parse((await params).id)
    const query = new URL(request.url).searchParams
    const baseId = id.parse(query.get('baseId'))
    const chunkId = query.get('chunkId')
    if (chunkId !== null && query.has('page')) throw new HttpError(400, '请按页码或分片定位')
    const target = chunkId ?? Number(query.get('page') ?? 1)
    return sendJson({ data: await listChunks(userId, baseId, versionId, target) })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}

const pageSize = 20
const pageNumber = z
  .number()
  .int()
  .min(1)
  .max(Math.ceil(documentChunks / pageSize))
type ChunkRow = Omit<Chunk, 'prefix' | 'tableHeader'> & {
  name: string
  totalChunks: number
  id: string
  ordinal: number
  previousEnd: number | null
}

// 页码从 1 开始，检索结果传分片 ID。定位和读取使用同一快照，版本切换后不跳到新版本的同序号分片。
async function listChunks(
  userId: string,
  baseId: string,
  versionId: string,
  target: number | string
): Promise<ChunkPage> {
  const anchor = typeof target === 'string' ? id.parse(target) : null
  const offset = anchor ? 0 : (pageNumber.parse(target) - 1) * pageSize
  const rows = await sql<ChunkRow>(
    `WITH target AS (
      SELECT v.id,v.name,v."totalChunks",
        CASE WHEN $4::text IS NULL THEN $5::int ELSE (a.ordinal / $6::int) * $6 END AS first_ordinal
      FROM document_version v
      JOIN knowledge_document d ON d.id=v."documentId" AND d."activeVersionId"=v.id AND d."userId"=v."userId"
      JOIN knowledge_base b ON b.id=d."baseId" AND b."userId"=d."userId"
      LEFT JOIN document_chunk a ON a."versionId"=v.id AND a.id=$4
      WHERE b."userId"=$1 AND b.id=$2 AND v.id=$3 AND v.status='ready' AND v.uploaded
        AND b."deletedAt" IS NULL AND d."deletedAt" IS NULL AND v."deletedAt" IS NULL AND v."cleanedAt" IS NULL
    )
    SELECT t.name,t."totalChunks",c.id,c.ordinal,c.text,c."headingPath",c.page,c.paragraph,
      c."startOffset",c."endOffset",p."endOffset" AS "previousEnd"
    FROM target t JOIN document_chunk c ON c."versionId"=t.id
      AND c.ordinal>=t.first_ordinal AND c.ordinal<t.first_ordinal+$6
    LEFT JOIN document_chunk p ON p."versionId"=t.id AND p.ordinal=c.ordinal-1
    ORDER BY c.ordinal`,
    [userId, baseId, versionId, anchor, offset, pageSize]
  )
  if (!rows.length) missing()
  const { name, totalChunks, ordinal } = rows[0]
  return {
    name,
    totalChunks,
    page: Math.floor(ordinal / pageSize) + 1,
    pages: Math.ceil(totalChunks / pageSize),
    items: rows.map(({ id, ordinal, text, headingPath, page, paragraph, startOffset, endOffset, previousEnd }) => ({
      id,
      ordinal,
      text,
      headingPath,
      page: page ?? undefined,
      paragraph: paragraph ?? undefined,
      startOffset,
      // 使用 UTF-16 位置取交集，跨列表页也能标出与前一片重合的部分。
      overlap: Math.max(0, Math.min(previousEnd ?? startOffset, endOffset) - startOffset)
    }))
  }
}
