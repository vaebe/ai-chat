import './paths.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { normalizeVectors } = await import('@/app/api/knowledge/search/embedding')
const { emptyScope, nextScope, checkRevision, scopeInput } = await import('@/app/ai/knowledge/server/scope')
const { ChatRequestSchema, validateQuestion } = await import('@/app/api/chat/request')
const { knowledgePrompt } = await import('@/app/api/chat/prompts')
const { fitToolStep, historyWithin } = await import('@/app/api/chat/context')
const { fingerprint, repeatStatus, transition } = await import('@/app/api/chat/turns')

const bases = [{ id: 'books', name: '手册' }]
const selection = { knowledgeMode: 'strict', baseIds: ['books'] }
const strict = nextScope(emptyScope(), selection, bases, 0)
const user = { id: 'u', role: 'user', parts: [{ type: 'text', text: '手册写了什么？' }] }
const reply = { id: 'r', role: 'assistant', parts: [{ type: 'text', text: '答复〔1〕' }] }
const input = {
  id: 'chat',
  message: user,
  timestamp: 1000,
  date: '2026-12-27 20:00:00',
  model: 'test',
  scopeRevision: 1
}
const completed = {
  turnId: 'u',
  turnStatus: 'completed',
  answerStatus: 'answered',
  scopeRevision: 1,
  knowledgeMode: 'strict',
  documentVersionIds: ['v']
}

test('相同轮次只能登记一次，重复请求保留原状态，不能换内容、模型或选库版本', () => {
  const digest = fingerprint(input)
  assert.equal(repeatStatus(undefined, digest), undefined)
  for (const turnStatus of ['processing', 'completed', 'cancelled', 'failed']) {
    const previous = { turnStatus, requestDigest: digest }
    assert.equal(
      repeatStatus(previous, fingerprint({ ...input, timestamp: 1001, date: '2026-12-27 20:00:01' })),
      turnStatus
    )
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
    baseIds: ['private'],
    knowledgeMode: 'off',
    message: { ...user, metadata: { citations: ['K5'] } }
  })
  assert.deepEqual(parsed, input)
  assert.equal(validateQuestion(parsed, strict), user.parts[0].text)
  for (const extra of [
    { role: 'assistant' },
    { role: 'system' },
    { parts: [{ type: 'tool-web_search', state: 'output-available' }] },
    { parts: [{ type: 'file', mediaType: 'image/png', url: 'https://invalid.test/file.png' }] },
    { parts: [{ type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AA==' }] }
  ]) {
    assert.equal(ChatRequestSchema.safeParse({ ...input, message: { ...user, ...extra } }).success, false)
  }
  const attachment = ChatRequestSchema.parse({
    ...input,
    message: {
      ...user,
      parts: [
        {
          type: 'file',
          mediaType: 'image/png',
          url: `/api/chat/attachments?message=u&file=${Date.now()}-0-1-${'a'.repeat(64)}`
        }
      ]
    }
  })
  assert.throws(() => validateQuestion(attachment, strict), { status: 400 })
  assert.doesNotThrow(() => validateQuestion({ ...attachment, scopeRevision: 0 }, emptyScope()))
  assert.throws(() => validateQuestion({ ...input, scopeRevision: undefined }, strict), { status: 409 })
})

test('拒绝未知模式、重复或过多选库、失效范围。清空版本也递增', () => {
  for (const invalid of [
    { ...selection, baseIds: ['a', 'a'] },
    { ...selection, baseIds: ['a', 'b', 'c', 'd'] },
    { ...selection, knowledgeMode: 'invalid' },
    { ...selection, knowledgeMode: 'off' }
  ])
    assert.equal(scopeInput.safeParse(invalid).success, false)
  assert.equal(nextScope(strict, selection, bases, 1), strict)
  const cleared = nextScope(strict, emptyScope(), [], 1)
  assert.equal(cleared.scopeRevision, 2)
  assert.throws(() => nextScope(cleared, selection, bases, 1), { status: 409 })
  const deleted = { ...strict, needsReselection: true }
  assert.throws(() => checkRevision(deleted, 1), { status: 409 })
  assert.equal(nextScope(deleted, selection, bases, 1).needsReselection, false)
})

test('上下文按完整轮次裁剪，旧工具缩短但不拆开，切库后不带入旧证据', () => {
  const tool = {
    type: 'tool-web_fetch',
    toolCallId: 't',
    state: 'output-available',
    input: {},
    output: 'x'.repeat(9000)
  }
  const ordinary = [user, { ...reply, parts: [tool] }]
  const history = [
    ...ordinary,
    { ...user, id: 'new', metadata: { ...completed, turnId: 'new' } },
    { ...reply, metadata: { ...completed, turnId: 'new' } }
  ]
  assert.equal(historyWithin(history, emptyScope(), 1).length, 0)
  const retained = historyWithin(history, emptyScope(), 4000)
  assert.equal(retained.length, 2)
  assert.match(retained[1].parts[0].output, /截短/)
  assert.equal(tool.output.length, 9000)
  assert.equal(historyWithin(history, nextScope(strict, emptyScope(), [], 1), 5000).length, 0)
  const prompt = knowledgePrompt('现在呢', [], history, strict, 5000)
  assert.deepEqual(JSON.parse(prompt.prompt).previousQuestions, [user.parts[0].text])
  assert.doesNotMatch(prompt.prompt, /答复/)
  assert.throws(() => knowledgePrompt('现在呢', [], history, strict, 1), { status: 400 })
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
