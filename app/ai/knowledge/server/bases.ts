import 'server-only'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { HttpError, missing } from '@/lib/http'
import type { KnowledgeBase, KnowledgeDocument } from '../types.ts'
import { sql, transaction, type Query } from '@/lib/db'
import { id, progress, type Version } from '@/app/api/knowledge/versions'
import { lockImports, invalidateBase } from '@/app/api/_shared/conversation-knowledge'
import { documentChunks } from '../import/limits.ts'
import type { Chunk } from '../import/split.ts'

const details = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default('')
})
export type BaseInput = z.input<typeof details>

export async function listBases(userId: string, baseId?: string, q: Query = sql): Promise<KnowledgeBase[]> {
  const rows = await q<Omit<KnowledgeBase, 'updatedAt'> & { updatedAt: Date }>(
    `SELECT b.id,b.name,b.description,b."updatedAt",
    count(d.id)::integer AS "documentCount",count(d."activeVersionId")::integer AS "readyCount",
    (SELECT count(*)::integer FROM conversation_knowledge_base a WHERE a."userId"=b."userId" AND a."baseId"=b.id) AS "conversationCount"
    FROM knowledge_base b LEFT JOIN knowledge_document d ON d."baseId"=b.id AND d."userId"=b."userId" AND d."deletedAt" IS NULL
    WHERE b."userId"=$1 AND b."deletedAt" IS NULL AND ($2::text IS NULL OR b.id=$2)
    GROUP BY b.id ORDER BY b."updatedAt" DESC,b.id`,
    [userId, baseId ?? null]
  )
  return rows.map((b) => ({ ...b, updatedAt: b.updatedAt.toISOString() }))
}

export async function saveBase(userId: string, input: BaseInput, create: boolean) {
  const { name, description } = details.parse(input)
  const baseId = create ? randomUUID() : details.extend({ id }).parse(input).id
  return transaction(async (q) => {
    if (create) {
      await q('INSERT INTO knowledge_base (id,"userId",name,description) VALUES ($1,$2,$3,$4)', [
        baseId,
        userId,
        name,
        description
      ])
    } else {
      await q(
        'UPDATE knowledge_base SET name=$3,description=$4,"updatedAt"=now() WHERE id=$1 AND "userId"=$2 AND "deletedAt" IS NULL',
        [baseId, userId, name, description]
      )
    }
    const [base] = await listBases(userId, baseId, q)
    return base ?? missing()
  })
}

export async function baseDetails(userId: string, baseId: string, q: Query = sql) {
  const [base] = await listBases(userId, id.parse(baseId), q)
  if (!base) missing()
  // 一条查询读出文档和两个版本，避免发布恰好发生在两次读取之间，导致页面误判任务丢失。
  const rows = await q<
    Version & {
      docId: string
      docName: string
      docUpdatedAt: Date
      activeVersionId: string | null
      pageCount?: number
      cloudBlocked: boolean
    }
  >(
    `SELECT d.id AS "docId",d.name AS "docName",d."updatedAt" AS "docUpdatedAt",d."activeVersionId",v.*,p."pageCount",
      (p."versionId" IS NOT NULL AND p."jobId" IS NULL AND p.recognized IS NULL) AS "cloudBlocked"
      FROM knowledge_document d LEFT JOIN document_version v ON d.id=v."documentId" AND d."userId"=v."userId"
      AND v.id IN (d."activeVersionId",d."pendingVersionId") AND v."deletedAt" IS NULL
      LEFT JOIN document_pdf p ON p."versionId"=v.id AND v.id=d."pendingVersionId"
      WHERE d."userId"=$1 AND d."baseId"=$2 AND d."deletedAt" IS NULL ORDER BY d."updatedAt" DESC,d.id`,
    [userId, base.id]
  )
  const documents = new Map<string, KnowledgeDocument>()
  for (const row of rows) {
    const document: KnowledgeDocument = documents.get(row.docId) ?? {
      id: row.docId,
      baseId: base.id,
      name: row.docName,
      updatedAt: row.docUpdatedAt.toISOString(),
      active: null,
      pending: null
    }
    if (row.id) document[row.id === row.activeVersionId ? 'active' : 'pending'] = progress(row)
    documents.set(row.docId, document)
  }
  // 两次读取间可能已发布新版本。详情统计和进度以同一批文档为准。
  const list = [...documents.values()]
  return {
    base: { ...base, documentCount: list.length, readyCount: list.filter((doc) => doc.active).length },
    documents: list
  }
}

const confirmation = z.object({
  id,
  name: details.shape.name,
  updatedAt: z.iso.datetime(),
  documentCount: z.number().int().nonnegative(),
  conversationCount: z.number().int().nonnegative()
})
export type BaseConfirmation = z.input<typeof confirmation>
const documentConfirmation = z.object({
  id,
  name: z.string().min(1).max(160),
  activeVersionId: id.nullable(),
  pendingVersionId: id.nullable()
})
export type DocumentConfirmation = z.input<typeof documentConfirmation>
type Removal = { kind: 'base'; expected: BaseConfirmation } | { kind: 'document'; expected: DocumentConfirmation }

export async function removeResource(userId: string, target: Removal, run = transaction) {
  const expected = target.kind === 'base' ? confirmation.parse(target.expected) : undefined
  const document = target.kind === 'document' ? documentConfirmation.parse(target.expected) : null
  const documentId = document?.id ?? null
  return run(async (q) => {
    await lockImports(q, userId)
    let baseId: string
    if (expected) {
      baseId = expected.id
      // 与导入按相同顺序锁账号、再锁库。等并发写入提交后，用独立查询复核用户确认过的范围。
      const [locked] = await q(
        'SELECT id FROM knowledge_base WHERE "userId"=$1 AND id=$2 AND "deletedAt" IS NULL FOR UPDATE',
        [userId, baseId]
      )
      if (!locked) missing()
      const [base] = await listBases(userId, baseId, q)
      if (!base) missing()
      if (
        base.name !== expected.name ||
        base.updatedAt !== expected.updatedAt ||
        base.documentCount !== expected.documentCount ||
        base.conversationCount !== expected.conversationCount
      ) {
        throw new HttpError(409, '知识库或关联对话已变化，请核对最新信息后重新确认删除')
      }
      await q('UPDATE knowledge_base SET "deletedAt"=now() WHERE "userId"=$1 AND id=$2', [userId, baseId])
      await invalidateBase(q, userId, baseId)
    } else {
      const [doc] = await q<DocumentConfirmation & { baseId: string }>(
        `SELECT d.id,d.name,d."activeVersionId",d."pendingVersionId",d."baseId" FROM knowledge_document d JOIN knowledge_base b
        ON b.id=d."baseId" AND b."userId"=d."userId" WHERE d."userId"=$1 AND d.id=$2
        AND d."deletedAt" IS NULL AND b."deletedAt" IS NULL FOR UPDATE OF b,d`,
        [userId, documentId]
      )
      if (!doc || !document) missing()
      if (
        doc.name !== document.name ||
        doc.activeVersionId !== document.activeVersionId ||
        doc.pendingVersionId !== document.pendingVersionId
      ) {
        throw new HttpError(409, '文档已变化，请核对最新版本后重新确认删除')
      }
      baseId = doc.baseId
      await q('UPDATE knowledge_base SET "updatedAt"=now() WHERE "userId"=$1 AND id=$2', [userId, baseId])
    }
    // 事务提交后立即阻断所有新读写。对象和索引由内部任务清理，失败可恢复。
    const docs = await q<{ id: string }>(
      `UPDATE knowledge_document SET "deletedAt"=now() WHERE "userId"=$1 AND "baseId"=$2
      AND "deletedAt" IS NULL AND ($3::text IS NULL OR id=$3) RETURNING id`,
      [userId, baseId, documentId]
    )
    await q(
      `DELETE FROM conversation_summary WHERE "userId"=$1 AND "versionIds" &&
      ARRAY(SELECT id FROM document_version WHERE "userId"=$1 AND "documentId"=ANY($2::text[]))`,
      [userId, docs.map((doc) => doc.id)]
    )
    await q(
      `UPDATE document_version SET "deletedAt"=now(),"purgeAt"=GREATEST(now(),"leaseUntil")
      WHERE "userId"=$1 AND "documentId"=ANY($2::text[]) AND "deletedAt" IS NULL`,
      [userId, docs.map((d) => d.id)]
    )
    return true
  })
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
export async function listChunks(
  userId: string,
  baseId: string,
  versionId: string,
  target: number | string,
  query: Query = sql
) {
  const anchor = typeof target === 'string' ? id.parse(target) : null
  const offset = anchor ? 0 : (pageNumber.parse(target) - 1) * pageSize
  const rows = await query<ChunkRow>(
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
    [userId, id.parse(baseId), id.parse(versionId), anchor, offset, pageSize]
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

export type ListedChunk = Awaited<ReturnType<typeof listChunks>>['items'][number]
