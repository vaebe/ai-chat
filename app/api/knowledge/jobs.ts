import 'server-only'
import { sql, transaction } from '@/lib/db'
import { lockImports } from '@/app/api/_shared/conversation-knowledge'
import { discardObject, discardUnusedCopies, documentPrefix, temporaryKey } from '@/app/api/knowledge/storage'

// 生效版只清理临时副本。删除文档时版本会先标记删除，之后才可回收原件和索引。
const expired = `("cleanedAt" IS NULL AND "purgeAt"<=now() AND (status<>'ready' OR "deletedAt" IS NOT NULL)
  AND ("leaseUntil" IS NULL OR "leaseUntil"<=now()))`
const staleTemp = `("tempCleanedAt" IS NULL
  AND "createdAt" <= now()-interval '24 hours' AND ("uploadUntil" IS NULL OR "uploadUntil"<=now())
  AND ("leaseUntil" IS NULL OR "leaseUntil"<=now()))`
const due = `("cleanupAfter" IS NULL OR "cleanupAfter"<=now()) AND (${expired} OR ${staleTemp})`

type ExpiredVersion = { id: string; userId: string }
async function clean({ id, userId }: ExpiredVersion) {
  const work = await transaction(async (q) => {
    await lockImports(q, userId)
    const [version] = await q<{ objectKey: string; purge: boolean; temp: boolean; documentId: string }>(
      `
      SELECT "objectKey","documentId",${expired} AS purge,${staleTemp} AS temp
      FROM document_version WHERE "userId"=$1 AND id=$2 AND ${due} FOR UPDATE`,
      [userId, id]
    )
    if (!version) return null
    await q(`UPDATE document_version SET "cleanupAfter"=now()+interval '5 minutes' WHERE id=$1 AND "userId"=$2`, [
      id,
      userId
    ])
    if (version.purge) {
      // 即使对象存储暂时不可用，也先收回读取权限和索引。下次维护时重试删除对象。
      await q('UPDATE document_version SET "deletedAt"=COALESCE("deletedAt",now()) WHERE id=$1 AND "userId"=$2', [
        id,
        userId
      ])
      await q(
        `UPDATE knowledge_document SET "pendingVersionId"=NULL,"updatedAt"=now()
        WHERE id=$1 AND "userId"=$2 AND "pendingVersionId"=$3`,
        [version.documentId, userId, id]
      )
      await q('UPDATE document_pdf SET body=NULL,"pageStarts"=NULL,"jobId"=NULL,recognized=NULL WHERE "versionId"=$1', [
        id
      ])
      await q('DELETE FROM document_chunk WHERE "versionId"=$1', [id])
    }
    return version
  })
  if (!work) return
  if (work.purge) {
    await discardObject(work.objectKey)
    await sql('UPDATE document_version SET "cleanedAt"=now() WHERE id=$1 AND "userId"=$2', [id, userId])
  }
  if (work.temp) {
    await discardObject(temporaryKey(id))
    // 24 小时后不再接受确认。清掉租约过期、校验失败或实例中断留下的副本，保留正式原件。
    await discardUnusedCopies(documentPrefix(work.documentId, id), work.objectKey)
    await sql('UPDATE document_version SET "tempCleanedAt"=now() WHERE id=$1 AND "userId"=$2', [id, userId])
  }
  await sql('UPDATE document_version SET "cleanupAfter"=NULL WHERE id=$1 AND "userId"=$2', [id, userId])
}

export async function runKnowledgeMaintenance() {
  const cleanup = await sql<ExpiredVersion>(
    `SELECT id,"userId" FROM document_version WHERE ${due} ORDER BY "createdAt" LIMIT 8`
  )
  const removed = await Promise.allSettled(cleanup.map(clean))
  return {
    cleanup: cleanup.length,
    cleanupFailures: removed.filter((r) => r.status === 'rejected').length
  }
}
