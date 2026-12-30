import 'server-only'
import { lockImports } from '@/app/api/_shared/conversation-knowledge'
import { hash, randomUUID } from 'node:crypto'
import { HttpError, missing } from '@/lib/http'
import { z } from 'zod'
import { id, progress, type metadata, type Version } from '@/app/api/knowledge/versions'
import type { VersionProgress } from '@/app/ai/knowledge/types'
import { decodeText, sourceText, type Chunk } from '@/app/ai/knowledge/import/split'
import { pluginFor } from '@/app/ai/knowledge/import/formats'
import { previewPageSize } from '@/app/ai/knowledge/import/limits'
import { maxPages } from '@/app/ai/knowledge/import/pdf'
import { documentStorage } from '@/app/api/knowledge/storage'
import { tokenize } from '@/app/api/knowledge/search/profile'
import { transaction, type Query } from '@/lib/db'

type Replay = { fingerprint: string; versionId: string }
type DocumentState = {
  id: string
  activeVersionId: string | null
  pendingVersionId: string | null
  nextVersion: number
}
export type ImportTx = {
  pdf: ReturnType<typeof pdfStore>
  lookup: (requestId: string) => Promise<Replay | undefined>
  remember: (requestId: string, replay: Replay) => Promise<void>
  document: (target: z.infer<typeof metadata>) => Promise<DocumentState>
  version: (versionId: string) => Promise<Version>
  discardPending: (documentId: string, versionId: string) => Promise<void>
  insert: (version: Version, replaced: string | null) => Promise<void>
  saveProgress: (version: Version) => Promise<VersionProgress>
  publishVersion: (version: Version) => Promise<VersionProgress>
  persistChunks: (version: Version, chunks: Chunk[]) => Promise<void>
  batch: (version: Version, count: number) => Promise<string[]>
  persistBatch: (version: Version, vectors: number[][]) => Promise<void>
  running: (now: Date) => Promise<number>
}
const weightedKeywords = `setweight(to_tsvector('simple',title),'A') || setweight(to_tsvector('simple',body),'B')`

function keywordParts(chunk: { prefix: string; text: string }) {
  return { title: tokenize(chunk.prefix).join(' '), body: tokenize(chunk.text).join(' ') }
}

async function publishVersion(q: Query, v: Version) {
  const [doc] = await q<{ baseId: string; activeVersionId: string | null }>(
    `SELECT "baseId","activeVersionId" FROM knowledge_document
    WHERE "userId"=$1 AND id=$2 AND "pendingVersionId"=$3 AND "deletedAt" IS NULL FOR UPDATE`,
    [v.userId, v.documentId, v.id]
  )
  if (!doc) missing()
  // ordinal 在同一版本内唯一且非负，段数和范围同时匹配才能证明整本书都已写完。
  const [ready] = await q(
    `SELECT count(*) FROM document_chunk WHERE "versionId"=$1
    HAVING count(*)=$3 AND bool_and(embedding IS NOT NULL AND "indexProfile"=$2 AND ordinal < $3)`,
    [v.id, v.indexProfile, v.totalChunks]
  )
  if (!ready) throw new HttpError(409, '文档片段不完整')
  if (doc.activeVersionId) {
    const [previous] = await q(
      `UPDATE document_version SET status='superseded', "purgeAt"=now()+interval '30 days', "updatedAt"=now()
      WHERE "userId"=$1 AND "documentId"=$2 AND status='ready' AND id=$3 AND "deletedAt" IS NULL RETURNING id`,
      [v.userId, v.documentId, doc.activeVersionId]
    )
    if (!previous) throw new HttpError(409, '生效版本已变化，请刷新文档列表')
  }
  await q(
    `UPDATE knowledge_document SET "activeVersionId"=$3,"pendingVersionId"=null,name=$4,"updatedAt"=now()
    WHERE "userId"=$1 AND id=$2`,
    [v.userId, v.documentId, v.id, v.name]
  )
  return writeVersion(q, v, doc.baseId)
}

async function saveProgress(q: Query, v: Version) {
  const [doc] = await q<{ baseId: string }>(
    `UPDATE knowledge_document SET "updatedAt"=now()
    WHERE "userId"=$1 AND id=$2 AND "pendingVersionId"=$3 AND "deletedAt" IS NULL RETURNING "baseId"`,
    [v.userId, v.documentId, v.id]
  )
  if (!doc) missing()
  return writeVersion(q, v, doc.baseId)
}

async function writeVersion(q: Query, v: Version, baseId: string) {
  const changed = await q(
    `UPDATE document_version SET status=$3,uploaded=$4,"totalChunks"=$5,"completedChunks"=$6,
    "leaseId"=$7,"leaseUntil"=$8,"errorCode"=$9,
    "cloudKeyHash"=CASE WHEN $4 THEN NULL ELSE "cloudKeyHash" END,
    "uploadUntil"=$10,"objectKey"=$11,"purgeAt"=CASE
      WHEN NOT $4 THEN "purgeAt"
      WHEN $3 <> 'ready' THEN now()+interval '24 hours'
      ELSE NULL END, "updatedAt"=now()
    WHERE "userId"=$1 AND id=$2 AND "deletedAt" IS NULL AND (NOT uploaded OR "objectKey"=$11) RETURNING id`,
    [
      v.userId,
      v.id,
      v.status,
      v.uploaded,
      v.totalChunks,
      v.completedChunks,
      v.leaseId,
      v.leaseUntil,
      v.errorCode,
      v.uploadUntil,
      v.objectKey
    ]
  )
  if (!changed.length) missing()
  await q('UPDATE knowledge_base SET "updatedAt"=now() WHERE "userId"=$1 AND id=$2', [v.userId, baseId])
  return progress(v)
}

function importTx(userId: string, q: Query): ImportTx {
  return {
    pdf: pdfStore(q),
    async lookup(requestId) {
      const [entry] = await q<{ fingerprint: string; versionId: string }>(
        'SELECT fingerprint,"versionId" FROM document_import WHERE "userId"=$1 AND "requestId"=$2',
        [userId, requestId]
      )
      return entry
    },
    async remember(requestId, { fingerprint, versionId }) {
      await q('INSERT INTO document_import ("userId","requestId",fingerprint,"versionId") VALUES ($1,$2,$3,$4)', [
        userId,
        requestId,
        fingerprint,
        versionId
      ])
    },
    async document({ baseId, documentId, name }) {
      const [base] = await q(
        'SELECT id FROM knowledge_base WHERE "userId"=$1 AND id=$2 AND "deletedAt" IS NULL FOR UPDATE',
        [userId, baseId]
      )
      if (!base) missing()
      if (!documentId) {
        const id = randomUUID()
        await q('INSERT INTO knowledge_document (id,"userId","baseId",name) VALUES ($1,$2,$3,$4)', [
          id,
          userId,
          baseId,
          name
        ])
        return { id, activeVersionId: null, pendingVersionId: null, nextVersion: 1 }
      }
      const [doc] = await q<DocumentState>(
        `SELECT d.id,d."activeVersionId",d."pendingVersionId",
        (SELECT COALESCE(max(version),0)+1 FROM document_version WHERE "documentId"=d.id) AS "nextVersion"
        FROM knowledge_document d WHERE d."userId"=$1 AND d."baseId"=$2 AND d.id=$3 AND d."deletedAt" IS NULL FOR UPDATE`,
        [userId, baseId, documentId]
      )
      return doc ?? missing()
    },
    async version(versionId) {
      const [v] = await q<Version>(
        `SELECT v.* FROM document_version v
        JOIN knowledge_document d ON d.id=v."documentId" AND d."userId"=v."userId"
        JOIN knowledge_base b ON b.id=d."baseId" AND b."userId"=d."userId"
        WHERE v."userId"=$1 AND v.id=$2 AND v."deletedAt" IS NULL AND d."deletedAt" IS NULL AND b."deletedAt" IS NULL
        AND (v.id=d."pendingVersionId" OR v.id=d."activeVersionId" OR v.status='superseded') FOR UPDATE OF v`,
        [userId, versionId]
      )
      return v ?? missing()
    },
    async discardPending(documentId, versionId) {
      const [doc] = await q<{ baseId: string }>(
        `UPDATE knowledge_document SET "pendingVersionId"=NULL,"updatedAt"=now()
         WHERE "userId"=$1 AND id=$2 AND "pendingVersionId"=$3 AND "deletedAt" IS NULL RETURNING "baseId"`,
        [userId, documentId, versionId]
      )
      if (!doc) missing()
      await q(
        `UPDATE document_version SET "deletedAt"=now(),"purgeAt"=GREATEST(now(),"uploadUntil")
        WHERE "userId"=$1 AND "documentId"=$2 AND id=$3`,
        [userId, documentId, versionId]
      )
      await q('UPDATE knowledge_base SET "updatedAt"=now() WHERE "userId"=$1 AND id=$2', [userId, doc.baseId])
    },
    async insert(v, replaced) {
      if (replaced)
        await q(
          `UPDATE document_version SET "deletedAt"=now(),"purgeAt"=GREATEST(now(),"uploadUntil") WHERE "userId"=$1 AND id=$2`,
          [userId, replaced]
        )
      await q(
        `INSERT INTO document_version (id,"userId","documentId",version,name,"requestId","objectKey",digest,
        size,"indexProfile",status,preparation,"pdfSelection","cloudSource","cloudKeyHash","purgeAt")
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'uploading',$11,$12,$13,$14,now()+interval '24 hours')`,
        [
          v.id,
          userId,
          v.documentId,
          v.version,
          v.name,
          v.requestId,
          v.objectKey,
          v.digest,
          v.size,
          v.indexProfile,
          v.preparation,
          v.pdfSelection,
          v.cloudSource,
          v.cloudKeyHash
        ]
      )
      // 签发直传地址之前即让原来的删库确认失效，签发失败也不能漏掉本次替换。
      await q(
        `WITH changed AS (
        UPDATE knowledge_document SET "pendingVersionId"=$3,"updatedAt"=now()
        WHERE "userId"=$1 AND id=$2 AND "deletedAt" IS NULL RETURNING "baseId"
      ) UPDATE knowledge_base SET "updatedAt"=now() FROM changed
        WHERE knowledge_base."userId"=$1 AND knowledge_base.id=changed."baseId"`,
        [userId, v.documentId, v.id]
      )
    },
    saveProgress: (v) => saveProgress(q, v),
    publishVersion: (v) => publishVersion(q, v),
    async persistChunks(v, chunks) {
      // 整本书分批写入，避免构造过大的 JSON 参数。各批次仍在同一事务中提交。
      for (let start = 0; start < chunks.length; start += 256) {
        const rows = chunks.slice(start, start + 256).map((c, index) => ({
          ...c,
          id: randomUUID(),
          ordinal: start + index,
          ...keywordParts(c)
        }))
        await q(
          `INSERT INTO document_chunk (id,"versionId",ordinal,"headingPath",page,paragraph,"startOffset","endOffset",text,prefix,"tableHeader","indexProfile",keywords)
        SELECT id,$1,ordinal,"headingPath",page,paragraph,"startOffset","endOffset",text,prefix,"tableHeader",$2,
         ${weightedKeywords}
        FROM jsonb_to_recordset($3::jsonb) AS c(id text,ordinal integer,"headingPath" text,page integer,paragraph integer,
          "startOffset" integer,"endOffset" integer,text text,prefix text,"tableHeader" text,title text,body text)`,
          [v.id, v.indexProfile, JSON.stringify(rows)]
        )
      }
    },
    async batch(v, count) {
      const chunks = await q<{ input: string }>(
        `SELECT prefix || text AS input FROM document_chunk
        WHERE "versionId"=$1 AND ordinal >= $2 AND ordinal < $2::integer + $4::integer
        AND "indexProfile"=$3 AND embedding IS NULL ORDER BY ordinal`,
        [v.id, v.completedChunks, v.indexProfile, count]
      )
      return chunks.map((c) => c.input)
    },
    async persistBatch(v, vectors) {
      const rows = await q(
        `UPDATE document_chunk c SET embedding=e.value::vector
        FROM jsonb_array_elements_text($1::jsonb) WITH ORDINALITY AS e(value,n)
        WHERE c."versionId"=$2 AND c.ordinal=$3::integer+e.n-1 AND c.embedding IS NULL
        AND c."indexProfile"=$4 RETURNING c.id`,
        [JSON.stringify(vectors), v.id, v.completedChunks, v.indexProfile]
      )
      if (rows.length !== vectors.length) throw new HttpError(409, '任务进度已变化')
    },
    async running(now) {
      const [row] = await q<{ count: number }>(
        `SELECT count(*)::integer AS count FROM document_version WHERE "userId"=$1
        AND "leaseUntil">$2 AND status='indexing' AND "deletedAt" IS NULL`,
        [userId, now]
      )
      return row.count
    }
  }
}

export function withImportTransaction<T>(userId: string, fn: (tx: ImportTx) => Promise<T>) {
  return transaction(async (q) => {
    await lockImports(q, userId)
    return fn(importTx(userId, q))
  })
}

// 只在已锁定、已校验归属的版本事务内调用。预览正文单独读取，列表与向量批次不加载全文。
function pdfStore(q: Query) {
  return {
    async state(id: string) {
      const [row] = await q<{ jobId: string | null; pageCount: number; submittedAt: Date; staged: boolean }>(
        'SELECT "jobId","pageCount","submittedAt",recognized IS NOT NULL AS staged FROM document_pdf WHERE "versionId"=$1',
        [id]
      )
      return row
    },
    async markSubmitted(id: string, pages: number) {
      // 发出请求前记录版本。若提交结果未知，不自动重发原件。
      await q(`INSERT INTO document_pdf ("versionId","pageCount","submittedAt") VALUES ($1,$2,now())`, [id, pages])
    },
    async pending(id: string, jobId: string) {
      await q('UPDATE document_pdf SET "jobId"=$2 WHERE "versionId"=$1', [id, jobId])
    },
    async stage(id: string, texts: string[], credits: number | null) {
      await q('UPDATE document_pdf SET recognized=$2,credits=$3,"jobId"=NULL WHERE "versionId"=$1', [
        id,
        texts,
        credits
      ])
    },
    async clearRecognition(id: string) {
      await q('UPDATE document_pdf SET recognized=NULL,credits=NULL,"jobId"=NULL WHERE "versionId"=$1', [id])
    },
    async recognized(id: string) {
      const [row] = await q<{ recognized: string[]; credits: number | null }>(
        'SELECT recognized,credits FROM document_pdf WHERE "versionId"=$1 AND recognized IS NOT NULL',
        [id]
      )
      return row
    },
    async save(id: string, pages: { text: string }[], text: string) {
      // PostgreSQL substring 按 Unicode 字符从 1 开始。每页之间有一个换行，末尾加哨兵。
      const starts = [1]
      for (const page of pages) starts.push(starts[starts.length - 1] + Array.from(page.text).length + 1)
      await q(
        `INSERT INTO document_pdf ("versionId","pageCount",body,"pageStarts") VALUES ($1,$2,$3,$4)
        ON CONFLICT ("versionId") DO UPDATE SET "pageCount"=excluded."pageCount",body=excluded.body,
        "pageStarts"=excluded."pageStarts","jobId"=NULL,recognized=NULL,credits=NULL`,
        [id, pages.length, text, starts]
      )
    },
    async text(id: string, page?: number) {
      const [row] = await q<{ body: string | null; pages: number | null }>(
        `SELECT CASE WHEN "pageStarts" IS NULL OR $2::integer IS NULL THEN body
          ELSE substring(body FROM "pageStarts"[$2] FOR "pageStarts"[$2+1]-"pageStarts"[$2]-1) END AS body,
          CASE WHEN "pageStarts" IS NOT NULL THEN "pageCount" END AS pages
         FROM document_pdf WHERE "versionId"=$1`,
        [id, page ?? null]
      )
      if (row?.body == null) throw new HttpError(409, 'PDF 解析正文不可用，请检查页码或重新导入')
      return { text: row.body, pages: row.pages ?? undefined }
    }
  }
}

export async function previewDocument(
  userId: string,
  versionId: string,
  page?: number
): Promise<{ name: string; text: string; pages?: number; startOffset?: number }> {
  if (page !== undefined) z.number().int().min(1).max(maxPages).parse(page)
  const initial = await withImportTransaction(userId, async (tx) => {
    const v = await tx.version(id.parse(versionId))
    if (!v.uploaded || v.status !== 'ready') return missing()
    if (v.preparation === 'worker-cloud' || pluginFor(v.name).output === 'pages')
      return { cached: true as const, name: v.name, ...(await tx.pdf.text(v.id, page)) }
    return { cached: false as const, v }
  })
  if (initial.cached) return { name: initial.name, text: initial.text, pages: initial.pages }
  const { v } = initial
  const bytes = await documentStorage.get(v.objectKey, v.size)
  if (bytes.length !== v.size || hash('sha256', bytes) !== v.digest) throw new HttpError(409, '文档原件校验失败')
  const plugin = pluginFor(v.name)
  const content =
    plugin.output === 'text'
      ? decodeText(bytes)
      : await plugin.read(new File([new Uint8Array(bytes)], v.name), 'browser')
  if (typeof content !== 'string' && !Array.isArray(content)) throw new HttpError(409, '原文不可用，请重新导入')
  const text = typeof content === 'string' ? content : sourceText(content)
  const current = await withImportTransaction(userId, (tx) => tx.version(v.id))
  if (current.status !== 'ready') return missing()
  const pages = Math.max(1, Math.ceil(text.length / previewPageSize))
  if (page !== undefined && page > pages) throw new HttpError(400, '预览页码超出范围')
  if (page === undefined || pages === 1) return { name: v.name, text }

  // 按 UTF-16 偏移分页，边界避开代理对，拼回去仍是原文。
  const boundary = (index: number) => {
    const pos = index * previewPageSize
    return /[\uDC00-\uDFFF]/.test(text.charAt(pos)) ? pos - 1 : pos
  }
  const startOffset = boundary(page - 1)
  return { name: v.name, text: text.slice(startOffset, boundary(page)), pages, startOffset }
}
