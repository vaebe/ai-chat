import './offline.mjs'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Pool } from 'pg'
import { Files } from 'files-sdk'
import { memory } from 'files-sdk/memory'

const { getChatAttachments, getKnowledgeDocuments } = await import('@/lib/object-storage')
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@/lib/prisma') return { shortCircuit: true, url: 'data:text/javascript,export const db = {}' }
    return next(name, context)
  }
})
const { chatObjectKey, signChatAttachments } = await import('@/app/ai/server/attachments')
const { cleanChatAttachments } = await import('@/app/ai/server/maintenance')
const { GET, POST } = await import('@/app/api/knowledge/jobs/route')
hooks.deregister()

const now = Date.now()
const cutoff = now - 86_400_000
const key = (turnId, letter = 'a') => `messages/${turnId}/${letter.repeat(64)}`
function bucket(...keys) {
  const adapter = memory({ initial: Object.fromEntries(keys.map((key) => [key, 'test'])) })
  for (const item of adapter.raw.values()) item.lastModified = cutoff - 1
  return new Files({ adapter })
}

function offlineConfig(t) {
  const previous = process.env
  process.env = {
    ...previous,
    CRON_SECRET: 'internal',
    DATABASE_URL: 'postgresql://offline.invalid/test',
    AWS_ENDPOINT_URL_S3: 'https://offline.invalid',
    AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'test',
    AWS_SECRET_ACCESS_KEY: 'test'
  }
  t.after(() => {
    process.env = previous
  })
}

test('只清理超过一天且消息未实际引用的附件，保留无法判定的记录和无关路径', async (t) => {
  offlineConfig(t)
  const file = { mediaType: 'image/png', filename: '样本.png', size: 16, digest: 'a'.repeat(64) }
  const [ticket] = await signChatAttachments('A', { id: 'thread', turnId: 'turn', files: [file] })
  const part = { type: 'file', mediaType: file.mediaType, filename: file.filename, url: ticket.reference }
  const live = chatObjectKey('A', 'thread', 'turn', part)
  const oldPart = { ...part, url: part.url.replace('-0-16-', `-14-${10.5 * 1024 * 1024}-`) }
  const legacy = chatObjectKey('A', 'thread', 'turn', oldPart)
  assert.match(live, /^messages\/turn\/[a-f0-9]{64}$/)
  assert.match(legacy, /^messages\/turn\/[a-f0-9]{64}$/)
  const retained = [
    live,
    legacy,
    key('boundary'),
    key('unknown'),
    key('broken'),
    key('mismatch'),
    key('bad.name'),
    key('too_long'.repeat(18)),
    key('upper', 'A'),
    'messages/test/other.txt',
    'rag/' + key('turn')
  ]
  const files = bucket(...retained, key('orphan'), key('deleted'), chatObjectKey('B', 'thread', 'turn', part))
  files.raw.get(key('boundary')).lastModified = cutoff
  files.raw.get(key('unknown')).lastModified = undefined
  const read = async (ids) => {
    assert.deepEqual(ids.sort(), ['broken', 'deleted', 'mismatch', 'orphan', 'turn'])
    const user = { userId: 'A', conversationId: 'thread', conversation: { userId: 'A' } }
    return [
      { ...user, id: 'turn', parts: JSON.stringify([part, oldPart]) },
      { ...user, id: 'mismatch', parts: '[]', conversation: { userId: 'B' } },
      { ...user, id: 'broken', parts: '{' }
    ]
  }
  const result = await cleanChatAttachments(files, read, now)
  assert.deepEqual(result, { scanned: 13, removed: 3, failed: 0, skipped: 2 })
  assert.deepEqual([...files.raw.keys()].sort(), retained.sort())
})

test('翻页进度跨实例保存，到末页后重新开始；数据库查询失败时不删除对象', async () => {
  const files = bucket(...Array.from({ length: 32 }, (_, i) => key('a' + i)), key('z'))
  const empty = async () => []
  const fail = async () => {
    throw new Error('读取失败')
  }
  await assert.rejects(cleanChatAttachments(files, fail, now), /读取失败/)
  assert.equal(files.raw.size, 33)
  for (const item of files.raw.values()) item.lastModified = now
  files.raw.get(key('z')).lastModified = cutoff - 1
  assert.equal((await cleanChatAttachments(files, empty, now)).scanned, 32)
  assert.ok(files.raw.has(key('z')))
  const next = new Files({ adapter: files.adapter })
  assert.equal((await cleanChatAttachments(next, empty, now)).removed, 1)
  assert.equal(files.raw.size, 32)
  files.raw.get(key('a1')).lastModified = cutoff - 1
  assert.equal((await cleanChatAttachments(next, empty, now)).removed, 1)
  assert.ok(!files.raw.has(key('a1')))
})

test('分页令牌失效后可从首页恢复，存储查询持续失败时不执行删除', async () => {
  const files = bucket(key('one'))
  await files.upload('maintenance/chat-attachments.cursor', 'expired')
  const list = files.list.bind(files)
  files.list = async () => {
    throw new Error('读取失败')
  }
  await assert.rejects(
    cleanChatAttachments(files, async () => [], now),
    /读取失败/
  )
  assert.ok(files.raw.has(key('one')))
  files.list = async (options) => {
    if (options.cursor) throw new Error('令牌失效')
    return list(options)
  }
  const result = await cleanChatAttachments(files, async () => [], now)
  assert.equal(result.removed, 1)
  assert.equal(files.raw.size, 0)
})

test('删除失败保留对象并计数，不妨碍其他文件清理和后续重试', async () => {
  const files = bucket(key('one'), key('two'))
  const empty = async () => []
  const remove = files.delete.bind(files)
  files.delete = async (name) => {
    if (name === key('one')) throw new Error('暂时不可用')
    return remove(name)
  }
  assert.deepEqual(await cleanChatAttachments(files, empty, now), { scanned: 2, removed: 1, failed: 1, skipped: 0 })
  assert.deepEqual([...files.raw.keys()], [key('one')])
  files.delete = remove
  assert.equal((await cleanChatAttachments(files, empty, now)).removed, 1)
})

function request(method, authorization = 'Bearer internal', path = 'jobs') {
  const headers = authorization ? { authorization } : {}
  return new Request('https://offline.invalid/api/knowledge/' + path, { method, headers })
}

test('维护入口拒绝错误路径、方法、缺失或不匹配的凭据，且不读写数据库或附件', async (t) => {
  offlineConfig(t)
  const query = t.mock.method(Pool.prototype, 'query', assert.fail)
  const download = t.mock.method(getChatAttachments(), 'download', assert.fail)
  for (const [method, handle] of [
    ['GET', GET],
    ['POST', POST]
  ]) {
    for (const header of [null, 'internal', 'Bearer wrong', 'Bearer internax', 'Bearer internal!']) {
      const response = await handle(request(method, header))
      assert.equal(response.status, 401)
      assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
    }
    assert.equal((await handle(request(method, 'Bearer internal', 'jobs/other'))).status, 401)
  }
  assert.equal((await GET(request('HEAD'))).status, 401)
  delete process.env.CRON_SECRET
  assert.equal((await GET(request('GET', 'Bearer undefined'))).status, 401)
  process.env.CRON_SECRET = ''
  assert.equal((await POST(request('POST', 'Bearer '))).status, 401)
  assert.equal(query.mock.callCount(), 0)
  assert.equal(download.mock.callCount(), 0)
})

test('GET 清理临时副本并报告单项失败，POST 重试过期原件，始终保留当前原件', async (t) => {
  offlineConfig(t)
  const live = 'documents/doc/v2/original'
  const expired = 'documents/doc/v1/original'
  const store = bucket(live, expired, 'staging/v2', 'documents/doc/v2/plan-abc')
  const storage = getKnowledgeDocuments()
  t.mock.method(storage, 'listAll', store.listAll.bind(store))
  const remove = t.mock.method(storage, 'delete', async (key) => {
    if (key === expired) throw new Error('存储暂不可用')
    return store.delete(key)
  })
  const uploads = bucket(key('recent'))
  uploads.raw.get(key('recent')).lastModified = now
  for (const name of ['download', 'list']) t.mock.method(getChatAttachments(), name, uploads[name].bind(uploads))

  // 用模拟查询提供已到期的批次，SQL 的时间条件和 5 分钟重试间隔需由真实数据库验收。
  const due = new Map([
    ['v1', { documentId: 'doc', objectKey: expired, purge: true, temp: false }],
    ['v2', { documentId: 'doc', objectKey: live, purge: false, temp: true }]
  ])
  const query = async (sql, args) => {
    if (sql.includes('FROM document_version')) {
      if (sql.includes('FOR UPDATE')) return { rows: [due.get(args[1])] }
      return { rows: [...due.keys()].map((id) => ({ id, userId: 'A' })) }
    }
    if (/SET "(?:tempCleanedAt|cleanedAt)"=now/.test(sql)) due.delete(args[0])
    return { rows: [] }
  }
  t.mock.method(Pool.prototype, 'query', query)
  t.mock.method(Pool.prototype, 'connect', async () => ({ query, release() {} }))

  const chatAttachments = { scanned: 1, removed: 0, failed: 0, skipped: 0 }
  const get = await GET(request('GET'))
  assert.equal(get.status, 200)
  assert.deepEqual(await get.json(), { cleanup: 2, cleanupFailures: 1, chatAttachments })
  assert.deepEqual([...store.raw.keys()], [live, expired])

  remove.mock.mockImplementation(store.delete.bind(store))
  const post = await POST(request('POST'))
  assert.deepEqual(await post.json(), { cleanup: 1, cleanupFailures: 0, chatAttachments })
  const repeated = await GET(request('GET'))
  assert.deepEqual(await repeated.json(), { cleanup: 0, cleanupFailures: 0, chatAttachments })
  assert.deepEqual([...store.raw.keys()], [live])
})

for (const failure of ['文档', '取消记录']) {
  test(`并行启动两类清理，${failure}清理失败仍等待附件扫描结束再返回 503`, async (t) => {
    offlineConfig(t)
    const documents = Promise.withResolvers()
    t.mock.method(Pool.prototype, 'query', async (sql) => {
      if (sql.includes('document_version')) return documents.promise
      if (failure === '取消记录') throw new Error('取消记录暂不可用')
      return { rows: [] }
    })
    const files = getChatAttachments()
    t.mock.method(files, 'download', async () => new Blob([]))
    const page = Promise.withResolvers()
    const list = t.mock.method(files, 'list', () => page.promise)
    const response = POST(request('POST'))
    await setImmediate()
    assert.equal(list.mock.callCount(), 1)
    if (failure === '文档') documents.reject(new Error('文档暂不可用'))
    else documents.resolve({ rows: [] })
    await setImmediate()
    assert.equal(await Promise.race([response, Promise.resolve('waiting')]), 'waiting')
    page.resolve({ items: [] })
    assert.equal((await response).status, 503)
  })
}
