import './offline.mjs'
import assert from 'node:assert/strict'
import { hash, randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { after, test } from 'node:test'
import { pdfSample } from './file-samples.mjs'

// 在内存 PostgreSQL 执行迁移与导入事务。登录、对象存储、解析和向量服务均离线模拟。
const require = createRequire(import.meta.resolve('prisma/package.json'))
const { PGlite } = require('@electric-sql/pglite')
const { vector } = require('@electric-sql/pglite/vector')
const db = new PGlite({ extensions: { vector } })
after(() => db.close())
const services =
  'data:text/javascript,' +
  encodeURIComponent(`
  export const session = {}
  export const auth = async () => ({ userId: "A" })
  const query = db => async (...args) => (await db.query(...args)).rows
  export const sql = (...args) => query(session.db)(...args)
  export const transaction = fn => session.db.transaction(tx => fn(query(tx)))
`)
const { session } = await import(services)
session.db = db
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === '@/lib/db' || name === '@clerk/nextjs/server'
      ? { shortCircuit: true, url: services }
      : next(name, context)
  }
})
const { savePersonalKey, switchSource, removePersonalKey } = await import('@/app/ai/config/server/llamaparse')
const { documentStore } = await import('@/app/ai/knowledge/server/documents')
const { createImports } = await import('@/app/ai/knowledge/import/server/imports')
const { cloudPdf } = await import('@/app/ai/knowledge/import/server/cloud')
const { makePlan } = await import('@/app/ai/knowledge/import/split')
const { getKnowledgeBase } = await import('@/app/ai/knowledge/actions')
hooks.deregister()

for (const name of ['knowledge', 'llamaparse']) {
  const sql = await readFile(new URL('../../prisma/' + name + '.sql', import.meta.url), 'utf8')
  await db.exec(sql)
  await db.exec(sql)
}
await db.exec(`INSERT INTO knowledge_base (id,"userId",name) VALUES ('manuals','A','手册')`)
await db.exec('CREATE TABLE conversation_knowledge_base ("userId" text, "baseId" text)')
process.env.LLAMA_KEY_ENCRYPTION_KEY = randomBytes(32).toString('base64')
const personal = 'offline-personal'
const site = 'offline-site'
const bytes = pdfSample(['local', ''])
const files = { sign: async () => ({ url: 'offline' }), get: async () => bytes, copy: async () => {} }
const embed = async (_, texts) => texts.map(() => [1, ...Array(767).fill(0)])
const api = createImports({ store: documentStore, files, cloud: cloudPdf, embed })
const authorize = (cloudSource, documentId) =>
  api.authorize('A', {
    name: '手册.pdf',
    requestId: randomUUID(),
    baseId: 'manuals',
    documentId,
    size: bytes.length,
    digest: hash('sha256', bytes),
    preparation: 'worker-cloud',
    pdfSelection: { pageCount: 2, pages: [2] },
    cloudSource
  })

test('站点未配置时个人可用，切回站点后两笔任务逆序完成，仍各用原 Key 和实际点数', async (t) => {
  delete process.env.LLAMA_CLOUD_API_KEY
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/projects')) return Response.json({ items: [{ id: 'p1', organization_id: 'org' }] })
    const auth = init.headers.Authorization
    const who = auth === 'Bearer ' + personal ? 'P' : auth === 'Bearer ' + site ? 'S' : '?'
    calls.push([init.method, who])
    if (init.method === 'POST') return Response.json({ id: who })
    assert.ok(url.endsWith('/' + who + '?expand=markdown,usage'))
    return Response.json({
      job: { id: who, status: 'COMPLETED', usage: { credits: who === 'P' ? 9 : 0 } },
      markdown: { pages: [{ page_number: 1, success: true, markdown: '识别' }] }
    })
  })
  await savePersonalKey('A', personal)
  const first = await authorize('personal')
  const poll = (ticket) => api.recognize('A', ticket.versionId)
  await poll(first)
  process.env.LLAMA_CLOUD_API_KEY = site
  await switchSource('A', 'site')
  const second = await authorize('site')
  await poll(second)
  assert.deepEqual((await poll(second)).usage, { source: 'site', credits: 0 })
  const result = await poll(first)
  assert.deepEqual(result.usage, { source: 'personal', credits: 9 })
  assert.deepEqual(await poll(first), result)
  assert.doesNotMatch(JSON.stringify([first, second, result]), /offline-personal|offline-site|keyHash/i)
  assert.deepEqual(calls, [
    ['POST', 'P'],
    ['POST', 'S'],
    ['GET', 'S'],
    ['GET', 'P']
  ])
})

test('知识库只公开可用来源，导入确认时的来源已失效就拒绝提交', async (t) => {
  process.env.LLAMA_CLOUD_API_KEY = site
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ items: [{ id: 'p', organization_id: 'org' }] })
  )
  await savePersonalKey('A', personal)
  const read = async () => (await getKnowledgeBase('manuals')).data.pdfCloud
  assert.equal(await read(), 'personal')
  await switchSource('A', 'site')
  assert.equal(await read(), 'site')
  await assert.rejects(authorize('personal'), { status: 409 })
  await assert.rejects(authorize(null), { status: 409 })
  delete process.env.LLAMA_CLOUD_API_KEY
  assert.equal(await read(), null)
  await switchSource('A', 'personal')
  assert.equal(await read(), 'personal')
  await assert.rejects(authorize('site'), { status: 409 })
  assert.equal(request.mock.callCount(), 1)
})

test('已提交后更换或移除个人 Key，旧任务停止，不能改用新 Key、站点或重传', async (t) => {
  process.env.LLAMA_CLOUD_API_KEY = site
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/projects')) return Response.json({ items: [{ id: 'p', organization_id: 'org' }] })
    calls.push(init.method)
    return Response.json({ id: 'submitted' })
  })
  for (const change of ['replace', 'remove']) {
    await savePersonalKey('A', personal)
    const ticket = await authorize('personal')
    const recognize = () => api.recognize('A', ticket.versionId)
    await recognize()
    if (change === 'replace') await savePersonalKey('A', 'another-personal')
    else await removePersonalKey('A')
    await assert.rejects(recognize(), /个人 Key 已更换|个人 Key 已移除/)
    await assert.rejects(recognize(), { status: 409 })
    assert.equal((await api.status('A', ticket.versionId)).status, 'failed')
  }
  assert.deepEqual(calls, ['POST', 'POST'])
})

test('个人和站点额度不足均只提示当前来源，不试另一把 Key', async (t) => {
  process.env.LLAMA_CLOUD_API_KEY = site
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/projects')) return Response.json({ items: [{ id: 'p', organization_id: 'org' }] })
    const auth = init.headers.Authorization
    calls.push(auth === 'Bearer ' + personal ? 'P' : auth === 'Bearer ' + site ? 'S' : '?')
    return new Response('sensitive', { status: 402 })
  })
  await savePersonalKey('A', personal)
  for (const [source, message] of [
    ['personal', '个人解析额度不足'],
    ['site', '站点解析额度不足']
  ]) {
    await switchSource('A', source)
    const ticket = await authorize(source)
    await assert.rejects(api.recognize('A', ticket.versionId), { status: 402, message })
    assert.equal((await api.status('A', ticket.versionId)).error, message)
  }
  assert.deepEqual(calls, ['P', 'S'])
})

test('点数缺失仍可入库，停用 Key 后只续索引和复用已完成版本，不重复识别或报告旧费用', async (t) => {
  process.env.LLAMA_CLOUD_API_KEY = site
  await switchSource('A', 'site')
  const service = t.mock.method(globalThis, 'fetch', async (_, init) =>
    init.method === 'POST'
      ? Response.json({ id: 'paid' })
      : Response.json({
          job: { id: 'paid', status: 'COMPLETED' },
          markdown: { pages: [{ page_number: 1, success: true, markdown: '识别' }] }
        })
  )
  const { versionId, documentId } = await authorize('site')
  const poll = () => api.recognize('A', versionId)
  await poll()
  assert.deepEqual((await poll()).usage, { source: 'site', credits: null })
  const pages = [
    { page: 1, text: 'local' },
    { page: 2, text: '识别' }
  ]
  await api.complete('A', versionId, makePlan('手册.pdf', pages, hash('sha256', bytes)))
  delete process.env.LLAMA_CLOUD_API_KEY
  const resume = await authorize(null, documentId)
  assert.equal(resume.status, 'pending')
  assert.equal(resume.url, undefined)
  assert.equal(resume.usage, undefined)
  assert.equal(service.mock.callCount(), 2)
  service.mock.mockImplementationOnce(async () => Response.json({ items: [{ id: 'p', organization_id: 'org' }] }))
  await savePersonalKey('A', personal)
  service.mock.resetCalls()
  const secret = process.env.LLAMA_KEY_ENCRYPTION_KEY
  t.after(() => {
    process.env.LLAMA_KEY_ENCRYPTION_KEY = secret
  })
  delete process.env.LLAMA_KEY_ENCRYPTION_KEY
  await assert.rejects(authorize('personal'), { status: 503 })
  assert.equal((await authorize('personal', documentId)).status, 'pending')
  assert.equal((await api.processVersion('A', versionId, 0, true)).status, 'ready')
  const reused = await authorize('personal', documentId)
  assert.equal(reused.status, 'ready')
  assert.equal(reused.usage, undefined)
  assert.equal(service.mock.callCount(), 0)
})
