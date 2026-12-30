import 'server-only'
import { transaction, sql } from '@/lib/db'
import { HttpError } from '@/lib/http'

export type UsageKey = { userId: string; operation: 'import' | 'query' | 'answer'; requestId: string }

export class RateLimitError extends HttpError {
  readonly retryAfterMs?: number

  constructor(message: string, retryAfterMs?: number) {
    super(429, message)
    if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0)
      this.retryAfterMs = retryAfterMs
  }
}

export function isRateLimited(error: unknown) {
  if (error instanceof HttpError) return error.status === 429
  return typeof error === 'object' && error !== null && 'statusCode' in error && error.statusCode === 429
}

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
  await sql(
    `UPDATE usage_reservation SET status=$4,actual=$5 WHERE "userId"=$1 AND operation=$2 AND "requestId"=$3 AND status='reserved'`,
    [key.userId, key.operation, key.requestId, status, actual]
  )
}
