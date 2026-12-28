import './offline.mjs'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { Files } from 'files-sdk'
import { memory } from 'files-sdk/memory'

// 存储使用 SDK 真实的内存适配器，任务入口不连接知识库或真实账号。
const stubs = new Map([
  ['@/lib/prisma', 'export const db = {}'],
  [
    '@/app/ai/knowledge/server/jobs',
    `export { workerAuthorized } from '${new URL('../../app/ai/knowledge/server/jobs.ts', import.meta.url).href}'
    export const runMaintenance = async () => ({ cleanup: 2 })`
  ],
  ['@/app/ai/server/maintenance', 'export const runChatMaintenance = async () => ({ scanned: 1 })']
])
const hooks = registerHooks({
  resolve(name, context, next) {
    if (stubs.has(name) && (name === '@/lib/prisma' || context.parentURL?.endsWith('/api/knowledge/jobs/route.ts')))
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stubs.get(name)) }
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

test('只清理超过一天且消息未实际引用的附件，保留无法判定的记录和无关路径', async (t) => {
  const previous = process.env
  process.env = {
    ...previous,
    AWS_ENDPOINT_URL_S3: 'https://offline.invalid',
    AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'test',
    AWS_SECRET_ACCESS_KEY: 'test'
  }
  t.after(() => {
    process.env = previous
  })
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

test('只有已鉴权的内部任务能够调度知识库和聊天附件清理', async (t) => {
  const previous = process.env
  process.env = { ...previous, CRON_SECRET: 'internal' }
  t.after(() => {
    process.env = previous
  })
  const make = (method, token) =>
    new Request('https://offline.invalid/api/knowledge/jobs', { method, headers: { authorization: 'Bearer ' + token } })
  assert.equal((await GET(make('GET', 'wrong'))).status, 401)
  const post = await POST(make('POST', 'internal'))
  assert.deepEqual(await post.json(), { cleanup: 2, chatAttachments: { scanned: 1 } })
  const get = await GET(make('GET', 'internal'))
  assert.deepEqual(await get.json(), { cleanup: 2, chatAttachments: { scanned: 1 } })
})
