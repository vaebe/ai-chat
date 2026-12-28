import './offline.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const { checkRevision } = await import('@/app/ai/knowledge/server/scope')

// 只替换登录、Prisma 详情与连接池。范围读取、权限过滤、版本检查和 Action 返回值走实际代码。
const fake =
  'data:text/javascript,' +
  encodeURIComponent(`
  export const state = {}
  export const auth = async () => ({ userId: 'owner' })
  export const db = { orm: { public: { AiConversation: {
    where() { return this }, include() { return this },
    first() { return { id: 'chat', messages: state.messages } }
  } } } }
  export class Pool {
    async connect() { return this }
    release() {}
    async query(sql, values) { return { rows: await state.query(sql, values) } }
  }
`)
const { state } = await import(fake)
const hooks = registerHooks({
  resolve(name, context, next) {
    if (['@clerk/nextjs/server', '@/lib/prisma', 'pg'].includes(name)) return { shortCircuit: true, url: fake }
    return next(name, context)
  }
})
const { getAiMessages } = await import('@/app/ai/server/conversations')
const { updateConversationKnowledge, getTurnStatus, cancelTurn } = await import('@/app/ai/server/actions')
hooks.deregister()

process.env.DATABASE_URL = 'postgres://offline.invalid/test'
const key = { id: 'chat', turnId: 'turn' }
const clear = { id: 'chat', knowledgeMode: 'off', baseIds: [], expectedRevision: 1 }

test('默认读取实际范围，刚选库的会话拒绝过期版本，清空后即使有历史知识库消息也能续聊', async () => {
  state.messages = []
  let current = {
    knowledgeMode: 'strict',
    scopeRevision: 1,
    bases: [{ id: 'b', name: '手册' }],
    needsReselection: false
  }
  state.query = (sql, values) => {
    if (sql.includes('FROM conversation_scope')) {
      assert.deepEqual(values, ['owner', 'chat'])
      return [current]
    }
    if (sql.includes('FROM ai_conversation')) return [{ id: 'chat' }]
    if (sql.includes('INSERT INTO conversation_scope')) {
      assert.deepEqual(values, ['owner', 'chat', 'off', 2])
      current = { ...current, knowledgeMode: 'off', scopeRevision: 2, bases: [] }
    }
    return []
  }
  const selected = (await getAiMessages('chat')).data
  assert.equal(selected.knowledgeMode, 'strict')
  assert.throws(() => checkRevision(selected, 0), { status: 409 })
  assert.equal((await updateConversationKnowledge({ ...clear, expectedRevision: 0 })).code, 409)
  assert.equal((await updateConversationKnowledge(clear)).data.scopeRevision, 2)
  state.messages = [{ metadata: JSON.stringify({ knowledgeMode: 'strict' }) }]
  const cleared = (await getAiMessages('chat')).data
  assert.equal(cleared.knowledgeMode, 'off')
  assert.doesNotThrow(() => checkRevision(cleared, 2))
  assert.throws(() => checkRevision(cleared, 1), { status: 409 })
})

test('没有选库记录时保留普通聊天，读取失败时不绕过选库限制', async () => {
  state.messages = []
  state.query = () => []
  assert.equal((await getAiMessages('chat')).data.scopeRevision, 0)
  state.query = () => {
    throw new Error('database unavailable')
  }
  assert.notEqual((await getAiMessages('chat')).code, 0)
  assert.equal((await updateConversationKnowledge(clear)).code, 503)
})

test('取消和轮次查询失败时返回服务错误，轮次查询只返回当前账号的状态', async () => {
  state.query = () => {
    throw new Error('database unavailable')
  }
  assert.equal((await cancelTurn(key)).code, 503)
  assert.equal((await getTurnStatus(key)).code, 503)
  state.query = (sql, args) => {
    assert.match(sql, /FROM ai_message/)
    if (args[1] !== 'chat') return []
    assert.deepEqual(args, ['owner', 'chat', 'turn'])
    return [{ role: 'user', metadata: JSON.stringify({ turnStatus: 'completed', requestDigest: 'private' }) }]
  }
  assert.equal((await getTurnStatus({ ...key, id: 'other' })).code, 404)
  assert.deepEqual((await getTurnStatus({ ...key, userId: 'other' })).data, { status: 'completed' })
})
