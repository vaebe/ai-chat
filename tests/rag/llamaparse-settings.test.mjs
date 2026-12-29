import './offline.mjs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { after, test } from 'node:test'

// 复用 Prisma 随附的内存 PostgreSQL。仅替换 Clerk 身份和数据库连接，实际执行迁移和业务 SQL。
const { PGlite } = createRequire(import.meta.resolve('prisma/package.json'))('@electric-sql/pglite')
const db = new PGlite()
after(() => db.close())
const services =
  'data:text/javascript,' +
  encodeURIComponent(`
  export const session = {}
  export const auth = async () => ({ userId: session.userId })
  export const sql = async (...args) => (await session.db.query(...args)).rows
`)
const { session } = await import(services)
session.db = db
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@clerk/nextjs/server' || name === '@/lib/db') return { shortCircuit: true, url: services }
    return next(name, context)
  }
})
const settings = await import('@/app/ai/config/actions')
const { POST, GET } = await import('@/app/api/config/llamaparse/route')
hooks.deregister()

const origin = 'https://offline.invalid'
async function save(key, extra = {}, headers = {}) {
  const request = new Request(origin + '/api/config/llamaparse', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ key, ...extra })
  })
  const response = await POST(request)
  return response.json()
}

const migration = await readFile(new URL('../../prisma/llamaparse.sql', import.meta.url), 'utf8')
await db.exec(migration)
await db.exec(migration)
const defaults = { source: 'site', last4: null }
process.env.LLAMA_KEY_ENCRYPTION_KEY = randomBytes(32).toString('base64')
const first = 'llx-test-project-3456'
const personal = { source: 'personal', last4: '3456' }
const projects = () => Response.json({ items: [{ id: 'p1', organization_id: 'org1' }] })

test('个人配置仅限登录账号，默认使用站点且不返回站点凭据或余额', async () => {
  session.userId = null
  assert.equal((await settings.readLlamaSettings()).code, 401)
  session.userId = 'new'
  assert.deepEqual((await settings.readLlamaSettings()).data, defaults)
})

test('个人 Key 仅接受同源已登录的 JSON 提交，无效输入不会发往 LlamaCloud', async () => {
  session.userId = null
  assert.equal((await save(first)).code, 401)
  session.userId = 'invalid'
  assert.equal((await save(first, {}, { origin: 'https://other.invalid' })).code, 403)
  assert.equal((await save(first, {}, { 'content-type': 'text/plain' })).code, 415)
  assert.equal((await save('1234')).code, 400)
  assert.equal((await save('x'.repeat(5000))).code, 413)
  assert.deepEqual((await settings.readLlamaSettings()).data, defaults)
})

test('首次保存和复测各发一次只读项目查询，同账号再次登录只能看到末四位', async (t) => {
  session.userId = 'owner'
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const request = new Request(url, init)
    calls.push({
      method: request.method,
      url: request.url,
      valid: request.headers.get('authorization') === 'Bearer ' + first
    })
    return projects()
  })
  assert.deepEqual((await save(first)).data, personal)
  session.userId = null
  assert.equal((await settings.testLlamaKey()).code, 401)
  session.userId = 'owner'
  assert.deepEqual((await settings.readLlamaSettings()).data, personal)
  assert.deepEqual((await settings.testLlamaKey()).data, personal)
  const expected = { method: 'GET', url: 'https://api.cloud.llamaindex.ai/api/v2/projects', valid: true }
  assert.deepEqual(calls, [expected, expected])
})

test('更换失败保留原凭据，区分无权限、限流、超时及异常响应，屏蔽供应商原文', async (t) => {
  session.userId = 'replace'
  const api = t.mock.method(globalThis, 'fetch', projects)
  await save(first)
  const replacement = 'llx-other-project-6789'
  for (const [reply, message] of [
    [() => new Response(replacement, { status: 403 }), /权限/],
    [() => new Response(replacement, { status: 429 }), /限流/],
    [() => Promise.reject(new DOMException(replacement, 'TimeoutError')), /超时/],
    [() => Promise.reject(new Error(replacement)), /网络/],
    [() => Response.json({ items: [] }), /项目/],
    [() => new Response(replacement), /项目/]
  ]) {
    api.mock.mockImplementation(reply)
    const result = await save(replacement)
    assert.notEqual(result.code, 0)
    assert.match(result.msg, message)
    assert.ok(!JSON.stringify(result).includes(replacement))
    assert.deepEqual((await settings.readLlamaSettings()).data, personal)
  }
  api.mock.mockImplementation(projects)
  assert.deepEqual((await save(replacement)).data, { source: 'personal', last4: '6789' })
})

test('同账号切回站点仍可复测和重新启用，移除后无法再复测或启用', async (t) => {
  session.userId = 'switch'
  const api = t.mock.method(globalThis, 'fetch', projects)
  await save(first)
  const inactive = { source: 'site', last4: '3456' }
  assert.deepEqual((await settings.setLlamaSource('site')).data, inactive)
  assert.deepEqual((await settings.testLlamaKey()).data, inactive)
  assert.deepEqual((await settings.setLlamaSource('personal')).data, personal)
  assert.deepEqual((await settings.removeLlamaKey()).data, defaults)
  assert.deepEqual((await settings.readLlamaSettings()).data, defaults)
  assert.equal((await settings.testLlamaKey()).code, 404)
  assert.equal((await settings.setLlamaSource('personal')).code, 404)
  assert.equal(api.mock.callCount(), 2)
})

test('两个账号的读取、复测、替换与删除互不影响，错误的加密密钥不能解出原凭据', async (t) => {
  const ids = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    ids.push(init.headers.Authorization === 'Bearer ' + first ? 'A' : 'B')
    return projects()
  })
  session.userId = 'A'
  await save(first)
  session.userId = 'B'
  assert.deepEqual((await settings.readLlamaSettings('A')).data, defaults)
  assert.equal((await settings.testLlamaKey('A')).code, 404)
  assert.equal((await settings.setLlamaSource('personal', 'A')).code, 404)
  await save('llx-second-7890', { userId: 'A' })
  await save('llx-replace-6789', { userId: 'A' })
  assert.deepEqual((await settings.testLlamaKey('A')).data, { source: 'personal', last4: '6789' })
  await settings.removeLlamaKey('A')
  session.userId = 'A'
  const original = process.env.LLAMA_KEY_ENCRYPTION_KEY
  try {
    process.env.LLAMA_KEY_ENCRYPTION_KEY = randomBytes(32).toString('base64')
    assert.equal((await settings.testLlamaKey()).code, 503)
    delete process.env.LLAMA_KEY_ENCRYPTION_KEY
    assert.equal((await save('llx-not-saved-5678')).code, 503)
  } finally {
    process.env.LLAMA_KEY_ENCRYPTION_KEY = original
  }
  assert.deepEqual((await settings.testLlamaKey()).data, personal)
  assert.deepEqual(ids, ['A', 'B', 'B', 'B', 'A'])
})

async function quota() {
  const response = await GET()
  return response.json()
}

const monthlyCap = {
  source_type: 'project',
  source_id: 'p1',
  configuration_type: 'limit_monthly_usage_credits',
  configuration_value: { numerator: 5000 },
  status: 'ACTIVE'
}

function usage(credits, projectId = 'p1') {
  return Response.json({
    group_by: ['project_id'],
    buckets: [{ dimensions: { project_id: projectId }, total_credits: credits, total_value: 700, metric_count: 10 }]
  })
}

test('已启用的个人 Key 只读查询同一项目本月剩余点数和更新时间', async (t) => {
  session.userId = 'quota'
  const api = t.mock.method(globalThis, 'fetch', projects)
  await save(first)
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T16:15:00Z') })
  const calls = []
  api.mock.mockImplementation(async (url, options) => {
    const request = new Request(url, options)
    calls.push(request)
    if (request.url.includes('/aggregate')) return usage(1240)
    return Response.json({ items: [monthlyCap] })
  })
  assert.deepEqual((await quota()).data, { used: 1240, remaining: 3760, updatedAt: '2026-12-31T16:15:00.000Z' })
  assert.equal(calls.length, 2)
  for (const request of calls) {
    assert.equal(request.method, 'GET')
    assert.ok(request.headers.get('authorization') === 'Bearer ' + first)
  }
  const metrics = new URL(calls.find(({ url }) => url.includes('/usage-metrics/aggregate')).url)
  assert.equal(metrics.searchParams.get('organization_id'), 'org1')
  assert.equal(metrics.searchParams.get('project_id'), 'p1')
  assert.equal(metrics.searchParams.get('group_by'), 'project_id')
  assert.equal(metrics.searchParams.get('day_on_or_after'), '2026-12-01')
  assert.equal(metrics.searchParams.get('day_on_or_before'), '2026-12-31')
  const limits = new URL(calls.find(({ url }) => url.includes('/quota-management')).url)
  assert.equal(limits.searchParams.get('source_type'), 'project')
  assert.equal(limits.searchParams.get('source_id'), 'p1')
  assert.equal(limits.searchParams.get('configuration_type'), 'limit_monthly_usage_credits')
})

test('手动刷新仍取最新用量，达到或超过月上限都只剩 0 点', async (t) => {
  session.userId = 'refresh'
  const api = t.mock.method(globalThis, 'fetch', projects)
  await save(first)
  for (const used of [5000, 5050]) {
    api.mock.mockImplementation(async (url) =>
      url.includes('/aggregate') ? usage(used) : Response.json({ items: [monthlyCap] })
    )
    const { data } = await quota()
    assert.equal(data.used, used)
    assert.equal(data.remaining, 0)
  }
})

test('上限查询失败、未配置本项目月上限或仅有其他限额时只返回真实已用值', async (t) => {
  session.userId = 'no-limit'
  const api = t.mock.method(globalThis, 'fetch', projects)
  await save(first)
  for (const limits of [
    () => Response.json({ items: [monthlyCap] }, { status: 403 }),
    () => Promise.reject(new Error(first)),
    () => Response.json({ items: [] }),
    () =>
      Response.json({
        items: [
          { ...monthlyCap, source_type: 'organization' },
          { ...monthlyCap, source_id: 'p2' },
          { ...monthlyCap, status: 'INACTIVE' },
          { ...monthlyCap, configuration_type: 'limit_daily_usage_credits' }
        ]
      })
  ]) {
    api.mock.mockImplementation(async (url) => (url.includes('/aggregate') ? usage(0) : limits()))
    const { data } = await quota()
    assert.equal(data.used, 0)
    assert.equal(data.remaining, null)
    assert.ok(data.updatedAt)
  }
})

test('未取得同项目本月用量时隐藏额度，保留已启用的 Key，不返回供应商原文', async (t) => {
  session.userId = 'no-usage'
  const api = t.mock.method(globalThis, 'fetch', projects)
  assert.deepEqual((await save(first)).data, personal)
  for (const metrics of [
    () => usage(1000, 'p2'),
    () => usage(null),
    () => usage(-1),
    () => Response.json({ group_by: ['project_id'], buckets: [] }),
    () => new Response(first, { status: 403 }),
    () => Promise.reject(new Error(first))
  ]) {
    api.mock.mockImplementation(async (url) =>
      url.includes('/aggregate') ? metrics() : Response.json({ items: [monthlyCap] })
    )
    const result = await quota()
    assert.equal(result.code, 0)
    assert.equal(result.data, null)
    assert.ok(!JSON.stringify(result).includes(first))
  }
  assert.deepEqual((await settings.readLlamaSettings()).data, personal)
})

test('未登录、其他账号或已切回站点时均不向供应商查询额度', async (t) => {
  session.userId = 'quota-owner'
  const api = t.mock.method(globalThis, 'fetch', projects)
  await save(first)
  session.userId = null
  assert.equal((await quota()).code, 401)
  session.userId = 'quota-visitor'
  assert.equal((await quota()).data, null)
  session.userId = 'quota-owner'
  await settings.setLlamaSource('site')
  assert.equal((await quota()).data, null)
  assert.equal(api.mock.callCount(), 1)
})

test('配置卡只展示可确认的点数，区分项目共享剩余、已用和不可见', async () => {
  const { quotaLabel } = await import('@/app/ai/config/quota')
  assert.equal(quotaLabel({ used: 1240, remaining: 3760 }), '本月项目剩余额度 3,760 点 · 项目共享')
  assert.equal(quotaLabel({ used: 5000, remaining: 0 }), '本月项目剩余额度 0 点 · 项目共享')
  assert.equal(quotaLabel({ used: 1240, remaining: null }), '本月项目已用 1,240 点')
  assert.equal(quotaLabel({ used: 0.0001, remaining: null }), '本月项目已用 0.0001 点')
  assert.equal(quotaLabel(null), '额度暂不可见')
})
