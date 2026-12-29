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
const { POST } = await import('@/app/api/config/llamaparse/route')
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
