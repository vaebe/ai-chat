import 'server-only'
import { Pool, type PoolClient } from 'pg'

let pool: Pool | undefined
function database() {
  if (!process.env.DATABASE_URL) throw new Error('未配置数据库')
  return (pool ??= new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 4,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000
  }))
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
  try {
    await client.query('BEGIN')
    const result = await fn(queryFor(client))
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
