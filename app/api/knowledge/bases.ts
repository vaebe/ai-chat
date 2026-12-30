import 'server-only'
import { z } from 'zod'
import { HttpError, missing } from '@/lib/http'
import type { KnowledgeBase, KnowledgeDocument } from '@/app/ai/knowledge/types'
import { sql, transaction, type Query } from '@/lib/db'
import { id, progress, type Version } from '@/app/api/knowledge/versions'
import { lockImports, invalidateBase } from '@/app/api/_shared/conversation-knowledge'

export const baseInput = z.strictObject({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default('')
})
export type BaseInput = z.input<typeof baseInput>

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

export async function baseDetails(userId: string, baseId: string) {
  const [base] = await listBases(userId, id.parse(baseId))
  if (!base) missing()
  // 一条查询读出文档和两个版本，避免发布恰好发生在两次读取之间，导致页面误判任务丢失。
  const rows = await sql<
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

export const baseConfirmation = z.strictObject({
  name: baseInput.shape.name,
  updatedAt: z.iso.datetime(),
  documentCount: z.number().int().nonnegative(),
  conversationCount: z.number().int().nonnegative()
})
export type BaseConfirmation = z.input<typeof baseConfirmation>
export const documentConfirmation = z.strictObject({
  name: z.string().min(1).max(160),
  activeVersionId: id.nullable(),
  pendingVersionId: id.nullable()
})
export type DocumentConfirmation = z.input<typeof documentConfirmation>
type Removal = { kind: 'base'; expected: BaseConfirmation } | { kind: 'document'; expected: DocumentConfirmation }

export async function removeResource(userId: string, resourceId: string, target: Removal) {
  const targetId = id.parse(resourceId)
  await transaction(async (q) => {
    await lockImports(q, userId)
    let baseId: string
    let documentId: string | null = null
    if (target.kind === 'base') {
      baseId = targetId
      const { expected } = target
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
      documentId = targetId
      const [doc] = await q<DocumentConfirmation & { baseId: string }>(
        `SELECT d.name,d."activeVersionId",d."pendingVersionId",d."baseId" FROM knowledge_document d JOIN knowledge_base b
        ON b.id=d."baseId" AND b."userId"=d."userId" WHERE d."userId"=$1 AND d.id=$2
        AND d."deletedAt" IS NULL AND b."deletedAt" IS NULL FOR UPDATE OF b,d`,
        [userId, documentId]
      )
      if (!doc) missing()
      const { expected } = target
      if (
        doc.name !== expected.name ||
        doc.activeVersionId !== expected.activeVersionId ||
        doc.pendingVersionId !== expected.pendingVersionId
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
    const documentIds = docs.map((doc) => doc.id)
    await q(
      `DELETE FROM conversation_summary WHERE "userId"=$1 AND "versionIds" &&
      ARRAY(SELECT id FROM document_version WHERE "userId"=$1 AND "documentId"=ANY($2::text[]))`,
      [userId, documentIds]
    )
    await q(
      `UPDATE document_version SET "deletedAt"=now(),"purgeAt"=GREATEST(now(),"leaseUntil")
      WHERE "userId"=$1 AND "documentId"=ANY($2::text[]) AND "deletedAt" IS NULL`,
      [userId, documentIds]
    )
  })
}
