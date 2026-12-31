import './paths.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { normalizeVectors } = await import('@/app/api/knowledge/search/embedding')
const { emptyScope } = await import('@/app/ai/knowledge/types')
const { nextScope, checkRevision, scopeInput } = await import('@/app/api/_shared/conversation-knowledge')
const { ChatRequestSchema } = await import('@/app/api/chat/request')
const { fitToolStep, historyWithin } = await import('@/app/api/chat/context')
const { fingerprint, repeatStatus, transition } = await import('@/app/api/chat/turns')

const base = { id: 'books', name: '手册' }
const selected = nextScope(emptyScope(), base, 0)
const user = { id: 'u', role: 'user', parts: [{ type: 'text', text: '手册写了什么？' }] }
const reply = { id: 'r', role: 'assistant', parts: [{ type: 'text', text: '答复〔1〕' }] }
const input = {
  id: 'chat',
  message: user,
  model: 'test',
  scopeRevision: 1
}
const completed = {
  turnId: 'u',
  turnStatus: 'completed',
  answerStatus: 'answered',
  scopeRevision: 1,
  baseId: 'books',
  documentVersionIds: ['v']
}

test('聊天请求不需要客户端时间，旧版传入的时间字段也不会保留', () => {
  assert.deepEqual(ChatRequestSchema.parse(input), input)
  assert.deepEqual(ChatRequestSchema.parse({ ...input, timestamp: 1000, date: '2026-12-27 20:00:00' }), input)
})

test('相同轮次只能登记一次，重复请求保留原状态，不能换内容、模型或选库版本', () => {
  const digest = fingerprint(input)
  assert.equal(repeatStatus(undefined, digest), undefined)
  for (const turnStatus of ['processing', 'completed', 'cancelled', 'failed']) {
    const previous = { turnStatus, requestDigest: digest }
    assert.equal(repeatStatus(previous, fingerprint(input)), turnStatus)
    for (const changed of [
      { message: { ...user, parts: [] } },
      { model: 'other' },
      { scopeRevision: 2 },
      { reasoningEffort: 'low' },
      { userTools: { enableWebSearch: true } }
    ]) {
      assert.throws(() => repeatStatus(previous, fingerprint({ ...input, ...changed })), { status: 409 })
    }
  }
})

test('主动停止、失败和保存成功互斥，迟到的事件不能重启或改写已结束的轮次', () => {
  for (const end of ['completed', 'cancelled', 'failed']) {
    assert.equal(transition('processing', end), end)
    for (const next of ['processing', 'completed', 'cancelled', 'failed']) assert.equal(transition(end, next), end)
  }
})

test('服务端只接受新用户输入，不接受客户端身份、来源、工具或伪造角色', () => {
  const parsed = ChatRequestSchema.parse({
    ...input,
    userId: 'B',
    publicQuery: '额外参数',
    baseId: 'private',
    message: { ...user, metadata: { citations: ['K5'] } }
  })
  assert.deepEqual(parsed, input)
  assert.equal(fingerprint({ ...input, publicQuery: '额外参数' }), fingerprint(input))
  for (const extra of [
    { role: 'assistant' },
    { role: 'system' },
    { parts: [{ type: 'tool-web_search', state: 'output-available' }] },
    { parts: [{ type: 'file', mediaType: 'image/png', url: 'https://invalid.test/file.png' }] },
    { parts: [{ type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AA==' }] }
  ]) {
    assert.equal(ChatRequestSchema.safeParse({ ...input, message: { ...user, ...extra } }).success, false)
  }
})

test('服务端按同一规则接受纯附件、图文和长文，仍拒绝过期选择', () => {
  const file = {
    type: 'file',
    mediaType: 'image/png',
    url: `/api/chat/attachments?message=u&file=${Date.now()}-0-1-${'a'.repeat(64)}`
  }
  const long = { type: 'text', text: '文'.repeat(100000) }
  for (const scope of [emptyScope(), selected]) {
    for (const parts of [[file], [file, long], [long]]) {
      const parsed = ChatRequestSchema.parse({
        ...input,
        scopeRevision: scope.scopeRevision,
        message: { ...user, parts }
      })
      assert.deepEqual(parsed.message.parts, parts)
      assert.doesNotThrow(() => checkRevision(scope, parsed.scopeRevision))
    }
    assert.throws(() => checkRevision(scope, 2), { status: 409 })
  }
  assert.throws(() => checkRevision(selected, undefined), { status: 409 })
})

test('选库前后均拒绝空问题、超限附件和合计超过十万字的正文', () => {
  const blank = { type: 'text', text: '  \n' }
  const large = {
    type: 'file',
    mediaType: 'image/png',
    url: `/api/chat/attachments?message=u&file=${Date.now()}-0-1048577-${'a'.repeat(64)}`
  }
  const text = { type: 'text', text: '文'.repeat(50001) }
  for (const { scopeRevision } of [emptyScope(), selected]) {
    for (const parts of [[], [blank], [large], [text, text]]) {
      const parsed = ChatRequestSchema.safeParse({ ...input, scopeRevision, message: { ...user, parts } })
      assert.equal(parsed.success, false)
    }
  }
})

test('创建和改选只接受一个知识库 ID 或明确清空，拒绝多选和额外字段', () => {
  assert.deepEqual(scopeInput.parse({ baseId: 'books' }), { baseId: 'books' })
  assert.deepEqual(scopeInput.parse({ baseId: null }), { baseId: null })
  for (const invalid of [
    {},
    { baseId: ' ' },
    { baseId: ['a', 'b'] },
    { baseIds: ['a', 'b'] },
    { baseId: 'a', baseIds: ['b'] },
    { baseId: null, enabled: true }
  ])
    assert.equal(scopeInput.safeParse(invalid).success, false)
})

test('只在换库或清空时递增版本，拒绝旧页面覆盖新选择，失效后可以重选或清空', () => {
  assert.deepEqual(selected, { baseId: 'books', baseName: '手册', scopeRevision: 1, needsReselection: false })
  assert.deepEqual(nextScope(selected, base, 1), selected)
  const replaced = nextScope(selected, { id: 'notes', name: '笔记' }, 1)
  assert.deepEqual(replaced, { baseId: 'notes', baseName: '笔记', scopeRevision: 2, needsReselection: false })
  assert.throws(() => nextScope(replaced, base, 1), { status: 409 })
  assert.throws(() => checkRevision(replaced, 1), { status: 409 })
  const cleared = nextScope(replaced, null, 2)
  assert.deepEqual(cleared, { ...emptyScope(), scopeRevision: 3 })
  assert.deepEqual(nextScope(cleared, null, 3), cleared)
  const deleted = { ...emptyScope(), scopeRevision: 3, needsReselection: true }
  assert.throws(() => checkRevision(deleted, 3), { status: 409 })
  assert.deepEqual(nextScope(deleted, null, 3), { ...emptyScope(), scopeRevision: 4 })
  assert.deepEqual(nextScope(deleted, base, 3), { ...selected, scopeRevision: 4 })
})

test('上下文按完整轮次裁剪，旧工具缩短但不拆开，换库不丢失早期问答', () => {
  const tool = {
    type: 'tool-web_fetch',
    toolCallId: 't',
    state: 'output-available',
    input: {},
    output: 'x'.repeat(9000)
  }
  const history = [
    { user, assistant: { ...reply, parts: [tool, ...reply.parts] } },
    { user: { ...user, id: 'new' }, assistant: { ...reply, id: 'next' }, meta: { ...completed, turnId: 'new' } }
  ]
  assert.equal(historyWithin(history, 1).length, 0)
  assert.deepEqual(
    historyWithin(history, 500).map((m) => m.id),
    ['new', 'next']
  )
  const retained = historyWithin(history, 4000)
  assert.equal(retained.length, 4)
  assert.match(retained[1].parts[0].output, /截短/)
  assert.equal(tool.output.length, 9000)
  assert.deepEqual(
    retained.map((m) => m.id),
    ['u', 'r', 'new', 'next']
  )
})

test('向量数量、维度与非法数值校验', () => {
  assert.deepEqual(normalizeVectors([[3, 4]], 1, 2), [[0.6, 0.8]])
  for (const bad of [[], [[1]], [[0, 0]], [[Infinity, 0]], [[NaN, 1]]]) assert.throws(() => normalizeVectors(bad, 1, 2))
})

test('工具连续调用超出窗口时保留当前问题和配对的调用与结果', () => {
  const last = { role: 'user', content: '当前问题' }
  const call = {
    role: 'assistant',
    content: [{ type: 'tool-call', toolCallId: 't', toolName: 'web_fetch', input: {} }]
  }
  const returned = {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 't',
        toolName: 'web_fetch',
        output: { type: 'text', value: '甲'.repeat(20000) }
      }
    ]
  }
  const kept = fitToolStep(
    [{ role: 'user', content: '历史'.repeat(1000) }, { role: 'assistant', content: '旧回答' }, last, call, returned],
    4800
  )
  assert.deepEqual(
    kept.map((m) => m.role),
    ['user', 'assistant', 'tool']
  )
  assert.equal(kept[0], last)
  assert.equal(kept[1].content[0].toolCallId, kept[2].content[0].toolCallId)
  assert.match(kept[2].content[0].output.value, /截短/)
  assert.equal(returned.content[0].output.value.length, 20000)
})
