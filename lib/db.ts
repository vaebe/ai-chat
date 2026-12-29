import 'server-only'
import { Pool, type PoolClient } from 'pg'

let pool: Pool | undefined
function database() {
  if (!process.env.DATABASE_URL) throw new Error('未配置数据库')
  if (pool) return pool
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 4,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000
  })
  // pg 会移除断开的空闲连接。监听错误，避免它冒泡成未捕获异常。
  pool.on('error', logDisconnect)
  return pool
}

function logDisconnect(error: Error) {
  console.warn('数据库连接中断', error.message)
}

// 只用于可重复的数据库操作，不能包住模型调用或任意业务事务。
export async function retryDatabase<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (!(error instanceof Error) || attempt >= 2) throw error
      const code = 'code' in error ? error.code : undefined
      if (
        code !== 'ECONNRESET' &&
        code !== 'ETIMEDOUT' &&
        code !== 'EPIPE' &&
        !/^Connection terminated( unexpectedly| due to connection timeout)?$/.test(error.message)
      )
        throw error
      logDisconnect(error)
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
    }
  }
}

export type Query = <T = Record<string, unknown>>(query: string, values?: unknown[]) => Promise<T[]>

function queryFor(client: Pool | PoolClient): Query {
  return async <T>(query: string, values: unknown[] = []) => {
    const result = await client.query(query, values)
    return result.rows as T[]
  }
}

export const sql: Query = (query, values) => {
  return queryFor(database())(query, values)
}

export async function transaction<T>(fn: (q: Query) => Promise<T>): Promise<T> {
  const client = await database().connect()
  client.on('error', logDisconnect)
  let discard = false
  try {
    await client.query('BEGIN')
    const result = await fn(queryFor(client))
    await client.query('COMMIT')
    return result
  } catch (error) {
    // 断线后回滚也会失败，保留最先发生的错误。
    try {
      await client.query('ROLLBACK')
    } catch {
      discard = true
    }
    throw error
  } finally {
    client.off('error', logDisconnect)
    client.release(discard)
  }
}
