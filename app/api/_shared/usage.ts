import 'server-only'
import { transaction, sql } from '@/lib/db'
import { HttpError } from '@/lib/http'
import { RateLimitError } from '@/lib/rate-limit'

export type UsageKey = { userId: string; operation: 'import' | 'query' | 'answer'; requestId: string }

// 仅导入需要跨实例协调并发。查询和回答直接登记用量，不等待导入批次。
export async function reserveUsage(key: UsageKey, amount: number) {
  await transaction(async (q) => {
    if (key.operation === 'import') {
      await q("SELECT pg_advisory_xact_lock(hashtext('ai-chat:rag:budget'))")
      const active = await q(
        `SELECT 1 FROM usage_reservation
         WHERE operation='import' AND status='reserved' AND "expiresAt">now() LIMIT 2`
      )
      if (active.length >= 2) throw new RateLimitError('知识库导入繁忙，请稍后重试', 60_000)
    }
    const rows = await q(
      `INSERT INTO usage_reservation ("userId",operation,"requestId",reserved,status,"expiresAt")
      VALUES ($1,$2,$3,$4,'reserved',now()+interval '6 minutes')
      ON CONFLICT ("userId",operation,"requestId") DO UPDATE SET status='reserved',actual=NULL,reserved=$4,
      "createdAt"=now(),"expiresAt"=now()+interval '6 minutes' WHERE usage_reservation.status='released' RETURNING "requestId"`,
      [key.userId, key.operation, key.requestId, amount]
    )
    if (!rows.length) throw new HttpError(409, '该批次已提交或等待用量核对')
  })
}
export async function settleUsage(key: UsageKey, tokens: number | undefined, rejected = false) {
  // 网关缺少用量时 AI SDK 会返回 NaN。仅把 PostgreSQL integer 能存储的用量结算为实际消耗。
  const actual =
    !rejected && tokens !== undefined && Number.isInteger(tokens) && tokens >= 0 && tokens <= 2_147_483_647
      ? tokens
      : null
  const status = rejected ? 'released' : actual === null ? 'unknown' : 'settled'
  const rows = await sql(
    `UPDATE usage_reservation SET status=$4,actual=$5 WHERE "userId"=$1 AND operation=$2 AND "requestId"=$3 AND status='reserved' RETURNING status`,
    [key.userId, key.operation, key.requestId, status, actual]
  )
  // 不能确认本次预占已结算或释放时，停止查询，避免重复提交。
  if (key.operation === 'query' && !rows.length) throw new HttpError(503, '无法确认本次检索用量，请稍后核对')
  if (key.operation === 'import' && !rows.length) throw new HttpError(503, '无法确认本批导入用量，请稍后核对')
  return status
}
