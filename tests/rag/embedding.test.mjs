import './offline.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { createGateway } from '@ai-sdk/gateway'
import { MockEmbeddingModelV4 } from 'ai/test'

// 保留真实 Gateway 和 embedMany 的返回及错误转换，只在当前测试进程替换 HTTP 与 SQL。
const fake =
  'data:text/javascript,' +
  encodeURIComponent(`
  export const state = {}
  export const gateway = { embeddingModel: (...args) => state.model(...args) }
  export const sql = (...args) => state.query(...args)
  export const transaction = (fn) => fn(sql)
`)
const { state } = await import(fake)
const hooks = registerHooks({
  resolve(name, context, next) {
    if (
      (name === '@ai-sdk/gateway' && context.parentURL?.endsWith('/app/ai/knowledge/search/embedding.ts')) ||
      (name === '@/lib/db' && context.parentURL?.endsWith('/app/ai/knowledge/server/usage.ts'))
    )
      return { shortCircuit: true, url: fake }
    return next(name, context)
  }
})
const { embedDocuments, embedQuery } = await import('@/app/ai/knowledge/search/embedding')
const { reserveUsage, settleUsage } = await import('@/app/ai/knowledge/server/usage')
hooks.deregister()
const { fixture, textInput } = await import('./import-fixtures.mjs')

function setup(fetch, activeImports = 0) {
  state.model = createGateway({ baseURL: 'https://offline.invalid', apiKey: 'offline', fetch }).embeddingModel
  const writes = []
  state.query = async (sql, args) => {
    if (sql.includes('pg_advisory_xact_lock')) return []
    if (sql.includes('FROM usage_reservation')) return Array(activeImports).fill({})
    if (sql.includes('INSERT INTO usage_reservation')) return [{ requestId: args[2] }]
    assert.match(sql, /UPDATE usage_reservation/)
    writes.push(args.slice(3))
    return []
  }
  return writes
}

test('连续导入 94 批无需每日预算，导入并发占满仍允许查询和回答', async () => {
  const writes = setup(assert.fail, 1)
  for (let i = 0; i < 94; i++) {
    const key = { userId: 'A', operation: 'import', requestId: 'batch-' + i }
    await reserveUsage(key, 16 * 2048)
    await settleUsage(key, 8000)
  }
  assert.equal(writes.length, 94)
  setup(assert.fail, 2)
  await assert.rejects(reserveUsage({ userId: 'B', operation: 'import', requestId: 'busy' }, 2048), {
    status: 429,
    retryAfterMs: 60000
  })
  for (const operation of ['query', 'answer']) {
    await reserveUsage({ userId: 'A', operation, requestId: 'next' }, 2048)
  }
})

test('网关缺少用量时向量仍可使用，异常用量保留预占，有效整数照常结算', async () => {
  const vector = [1, ...Array(767).fill(0)]
  const writes = setup(async () => Response.json({ embeddings: [vector] }))
  assert.deepEqual(await embedQuery('A', '提问', 'query'), vector)
  assert.deepEqual(writes, [['unknown', null]])
  const key = { userId: 'A', operation: 'import', requestId: 'batch' }
  for (const tokens of [undefined, NaN, Infinity, -1, 1.2, 2_147_483_648]) {
    await settleUsage(key, tokens)
    assert.deepEqual(writes.at(-1), ['unknown', null])
  }
  for (const tokens of [0, 123, 2_147_483_647]) {
    await settleUsage(key, tokens)
    assert.deepEqual(writes.at(-1), ['settled', tokens])
  }
})

test('Gateway 包装的 429 释放预占和租约，保留断点并传递 Retry-After，服务端不自行重试', async () => {
  let calls = 0
  const writes = setup(async () => {
    calls++
    return Response.json(
      { error: { type: 'rate_limit_exceeded', message: '限流' } },
      { status: 429, headers: { 'Retry-After': '120' } }
    )
  })
  const env = fixture({ embed: ({ userId, texts, id }) => embedDocuments(userId, texts, id) })
  const { versionId } = await env.stageText('A', textInput())
  await assert.rejects(env.api.processVersion('A', versionId, 0), { status: 429, retryAfterMs: 120000 })
  const result = await env.api.status('A', versionId)
  assert.equal(result.status, 'pending')
  assert.match(result.error, /繁忙/)
  assert.equal(result.completedChunks, 0)
  assert.ok(result.resume)
  assert.equal(env.versions.get(versionId).leaseId, null)
  assert.deepEqual(writes.at(-1), ['released', null])
  assert.equal(calls, 1)
})

test('向量服务直接返回 429 时也识别 HTTP 日期格式的 Retry-After', async (t) => {
  const writes = setup()
  const now = Date.UTC(2026, 11, 27)
  t.mock.method(Date, 'now', () => now)
  state.model = () =>
    new MockEmbeddingModelV4({
      async doEmbed() {
        throw Object.assign(new Error('限流'), {
          statusCode: 429,
          responseHeaders: { 'retry-after': new Date(now + 90_000).toUTCString() }
        })
      }
    })
  await assert.rejects(embedQuery('A', '提问', 'limited'), { status: 429, retryAfterMs: 90_000 })
  assert.deepEqual(writes, [['released', null]])
})

test('查询向量在预留额度后核对删除和停止，未提交时释放预留', async () => {
  let calls = 0
  const writes = setup(async () => {
    calls++
    throw new Error('不应调用网关')
  })
  await assert.rejects(
    embedQuery('A', '旧标题', 'deleted', {
      check: async () => {
        throw new Error('资料已删除')
      }
    }),
    /资料已删除/
  )
  const controller = new AbortController()
  await assert.rejects(
    embedQuery('A', '原问题', 'stopped', { signal: controller.signal, check: async () => controller.abort() }),
    { name: 'AbortError' }
  )
  assert.deepEqual(writes, [
    ['released', null],
    ['released', null]
  ])
  assert.equal(calls, 0)
})
