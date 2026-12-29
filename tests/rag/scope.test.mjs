import './offline.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const { checkRevision } = await import('@/app/ai/knowledge/server/scope')

// 只替换登录、Prisma、标题模型与连接池。范围读取、权限过滤、版本检查和 Action 返回值走实际代码。
const fake =
  'data:text/javascript,' +
  encodeURIComponent(`
  export * from '${import.meta.resolve('ai')}'
  export const state = { userId: 'owner' }
  export const auth = async () => ({ userId: state.userId })
  export const db = { orm: { public: { AiConversation: {
    where({id, userId, deletedAt, name}) {
      const owned = id === 'chat' && userId === 'owner' && deletedAt === null
      return {
        include: () => ({ first: () => owned ? { id, messages: state.messages } : null }),
        updateAndCount(info) {
          if (!owned || state.name !== name) return 0
          state.name = info.name
          return 1
        }
      }
    }
  }, AiMessage: {
    where({conversationId, userId}) {
      return {
        where(check) {
          const owned = check({ conversation: { some: (key) =>
            key.id === conversationId && key.userId === userId && userId === 'owner' && key.name === state.name
          } })
          return { orderBy: () => ({ limit: (n) => ({ all: () => owned ? state.messages.slice(0, n) : [] }) }) }
        }
      }
    }
  } } } }
  export const generateText = async ({ prompt }) => {
    state.prompts.push(prompt)
    state.onTitle?.()
    return { text: JSON.stringify({name: '模型标题', desc: ''}) }
  }
  export class Pool {
    async connect() { return this }
    release() {}
    async query(sql, values) { return { rows: await state.query(sql, values) } }
  }
`)
const { state } = await import(fake)
const hooks = registerHooks({
  resolve(name, context, next) {
    if (['@clerk/nextjs/server', '@/lib/prisma', 'pg', 'ai'].includes(name)) return { shortCircuit: true, url: fake }
    return next(name, context)
  }
})
const { generateAiConversationTitle, getAiMessages, updateConversationKnowledge, getTurnStatus, cancelTurn } =
  await import('@/app/ai/actions')
const { conversationContext } = await import('@/app/ai/server/history')
const { retrieve } = await import('@/app/ai/knowledge/search/retrieval')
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
  state.messages = [{ parts: '[]', metadata: JSON.stringify({ knowledgeMode: 'strict' }) }]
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

test('标题只允许完整的普通首轮交给模型，手动改名优先', async (t) => {
  t.after(() => {
    delete state.onTitle
  })
  const message = (role, meta = {}) => ({
    id: role === 'user' ? 'u' : 'a',
    role,
    parts: JSON.stringify([{ type: 'text', text: role === 'user' ? '第一问' : '第一答' }]),
    metadata: JSON.stringify({ knowledgeMode: 'off', turnStatus: 'completed', turnId: 'u', ...meta })
  })
  const user = message('user')
  const answer = message('assistant')
  state.prompts = []
  state.messages = []
  state.name = 'New Chat'
  assert.notEqual((await generateAiConversationTitle('chat')).code, 0)
  assert.equal(state.name, 'New Chat')
  for (const messages of [
    [message('user', { knowledgeMode: 'strict' }), answer],
    [user, message('assistant', { knowledgeMode: 'mixed' })],
    [message('user', { turnStatus: 'processing' })],
    [message('user', { turnStatus: 'cancelled' })],
    [message('user', { turnStatus: 'failed' })],
    [user],
    [user, message('user')],
    [user, message('assistant', { turnId: 'another' })],
    [user, message('assistant', { answerStatus: 'partial' })]
  ]) {
    state.messages = messages
    state.name = 'New Chat'
    assert.equal((await generateAiConversationTitle('chat')).data?.name, '第一问')
  }
  assert.deepEqual(state.prompts, [])
  state.messages = [user, answer]
  state.name = 'New Chat'
  assert.equal((await generateAiConversationTitle('chat')).data.name, '模型标题')
  assert.match(state.prompts[0], /第一问.*第一答/)
  state.name = 'New Chat'
  state.onTitle = () => {
    state.name = '手动改名'
  }
  assert.notEqual((await generateAiConversationTitle('chat')).code, 0)
  assert.equal(state.name, '手动改名')
})

const scope = {
  knowledgeMode: 'strict',
  scopeRevision: 2,
  baseIds: ['handbooks'],
  bases: [{ id: 'handbooks', name: '资料' }],
  needsReselection: false
}
const turn = { userId: 'owner', id: 'chat', turnId: 'follow-up', scope }
const refs = [
  { documentId: 'd', versionId: 'v', chunkId: 'a' },
  { documentId: 'd2', versionId: 'v2', chunkId: 'b' }
]
const sources = [
  { ...refs[0], name: '甲手册.md' },
  { ...refs[1], name: '乙手册.md' }
]
function round(n) {
  const metadata = { turnId: 'u' + n, turnStatus: 'completed', knowledgeMode: 'strict', scopeRevision: 2 }
  return [
    { id: metadata.turnId, role: 'user', metadata, parts: [{ type: 'text', text: '如何导入' + n }] },
    {
      id: 'a' + n,
      role: 'assistant',
      parts: [{ type: 'text', text: '旧回答' }],
      metadata: {
        ...metadata,
        answerStatus: 'answered',
        documentVersionIds: ['v', 'v2'],
        citations: [...refs, { ...refs[0], chunkId: 'wrong', name: '假标题' }],
        retrieval: { items: [{ chunkId: 'candidate' }] }
      }
    }
  ]
}

test('刷新后只凭已核验的引用标题追问，单数指代先澄清，比较两者时各查一次', async () => {
  const requests = []
  state.query = (sql, args) => {
    if (sql.includes('document_chunk')) {
      requests.push(args)
      return [...sources, { ...sources[0], documentId: 'wrong-doc', chunkId: 'wrong', name: '错配标题' }]
    }
    return [{ id: 'v' }, { id: 'v2' }]
  }
  const { previous } = await conversationContext(turn, round(1))
  assert.deepEqual(previous, { text: '如何导入1', titles: ['甲手册.md', '乙手册.md'] })
  assert.deepEqual(requests, [['owner', ['handbooks'], ['a', 'b', 'wrong']]])
  const targets = []
  const ask = (query) =>
    retrieve(
      { userId: 'owner', baseIds: scope.baseIds, requestId: 'id', previous, query },
      {
        corpus: async () => ({ status: 'ready', documents: sources.map((s) => ({ ...s, id: s.documentId })) }),
        embed: async () => [1, 0],
        candidates: async ({ documentId }) => {
          targets.push(documentId)
          return []
        }
      }
    )
  assert.match((await ask('它怎么处理？')).clarification, /请说明/)
  assert.deepEqual(targets, [])
  await ask('两者有什么不同？')
  assert.deepEqual(targets, ['d', 'd2'])
})

test('六轮后摘要保留用户问题与两份已核验的标题。保存前切库或换版不写旧摘要', async () => {
  const history = Array.from({ length: 6 }, (_, i) => round(i)).flat()
  for (const change of ['none', 'switch', 'replace']) {
    let inTransaction = false
    const writes = []
    state.query = (sql, args) => {
      if (sql === 'BEGIN') inTransaction = true
      if (sql === 'COMMIT' || sql === 'ROLLBACK') inTransaction = false
      if (sql.includes('document_chunk')) return sources
      if (sql.includes('FROM document_version'))
        return inTransaction && change === 'replace' ? [{ id: 'v2' }] : [{ id: 'v' }, { id: 'v2' }]
      if (sql.includes('FROM ai_conversation')) return [{ id: turn.id }]
      if (sql.includes('FROM conversation_scope'))
        return [{ ...scope, scopeRevision: change === 'switch' ? 3 : scope.scopeRevision }]
      if (sql.includes('INSERT INTO conversation_summary')) writes.push({ inTransaction, content: args.at(-1) })
      return []
    }
    const result = await conversationContext(turn, history)
    const expected = [0, 1, 2].map((i) => '如何导入' + i + ' · 甲手册.md · 乙手册.md').join('\n')
    if (change === 'none') assert.equal(result.summary, expected)
    assert.deepEqual(writes, change === 'none' ? [{ inTransaction: true, content: expected }] : [])
  }
  state.query = () => [{ id: 'v2' }]
  const replaced = await conversationContext(turn, history)
  assert.deepEqual(replaced.history, [])
  assert.equal(replaced.summary, '')
  assert.equal(replaced.previous, undefined)
})

test('会话回放按登录用户授权，失效引用的文字仍然可读', async (t) => {
  t.after(() => {
    state.userId = 'owner'
  })
  state.messages = round(1).map((row) => ({
    ...row,
    parts: JSON.stringify(row.parts),
    metadata: JSON.stringify(row.metadata)
  }))
  state.query = () => []
  state.userId = null
  assert.equal((await getAiMessages('chat')).code, 401)
  state.userId = 'other'
  assert.equal((await getAiMessages('chat')).code, 404)
  state.userId = 'owner'
  const { data } = await getAiMessages('chat')
  assert.equal(JSON.parse(data.messages[1].parts)[0].text, '旧回答')
  const meta = JSON.parse(data.messages[1].metadata)
  assert.equal(meta.citations[0].name, '来源不可用')
  assert.equal(meta.retrieval.items[0].name, '来源不可用')
})
