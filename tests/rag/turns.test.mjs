import './offline.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { normalizeVectors } = await import('@/app/ai/knowledge/search/embedding')
const { emptyScope, nextScope, checkRevision, ownedBases, scopeInput } = await import('@/app/ai/knowledge/server/scope')
const { ChatRequestSchema, validateQuestion } = await import('@/app/api/chat/request')
const { claimTurn, completeTurn, checkActive, cancelRecordedTurn, fingerprint, recordedTurnStatus } =
  await import('@/app/ai/server/turns')
const { knowledgePrompt } = await import('@/app/api/chat/prompts')
const { fitToolStep, historyWithin } = await import('@/app/api/chat/context')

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
const turn = { userId: 'A', id: 'chat', turnId: 'u', scope: strict }
const completed = {
  turnId: 'u',
  turnStatus: 'completed',
  answerStatus: 'answered',
  scopeRevision: 1,
  knowledgeMode: 'strict',
  documentVersionIds: ['v']
}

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

test('拒绝未知模式、重复或过多选库、混入他人的库和失效范围。清空版本也递增', async () => {
  for (const invalid of [
    { ...selection, baseIds: ['a', 'a'] },
    { ...selection, baseIds: ['a', 'b', 'c', 'd'] },
    { ...selection, knowledgeMode: 'invalid' },
    { ...selection, knowledgeMode: 'off' }
  ])
    assert.equal(scopeInput.safeParse(invalid).success, false)
  await assert.rejects(
    ownedBases(async () => bases, 'A', ['books', 'private']),
    { status: 404 }
  )
  assert.equal(nextScope(strict, selection, bases, 1), strict)
  const cleared = nextScope(strict, emptyScope(), [], 1)
  assert.equal(cleared.scopeRevision, 2)
  assert.throws(() => nextScope(cleared, selection, bases, 1), { status: 409 })
  const deleted = { ...strict, needsReselection: true }
  assert.throws(() => checkRevision(deleted, 1), { status: 409 })
  assert.equal(nextScope(deleted, selection, bases, 1).needsReselection, false)
})

// 仅替换查询返回值，认领、冲突、引用版本复核、取消和最终提交都走实际服务。
function db() {
  const state = { messages: new Map(), scope: strict, deleted: false, version: true, pending: new Set() }
  const query = async (sql, args) => {
    if (sql.includes('pg_advisory_xact_lock')) return []
    const [owner, id, msg] = args
    if (sql.startsWith('SELECT id FROM ai_conversation'))
      return !state.deleted && args[1] === 'A' && args[0] === 'chat' ? [{ id: args[0] }] : []
    if (sql.includes('INSERT INTO pending_turn_cancel')) {
      state.pending.add(JSON.stringify(args))
      return []
    }
    if (sql.includes('DELETE FROM pending_turn_cancel'))
      return state.pending.delete(JSON.stringify(args)) ? [{ turnId: msg }] : []
    if (sql.includes('FROM conversation_scope')) return [state.scope]
    if (sql.includes('FROM document_version')) return state.version && args[1].includes('books') ? [{ id: 'v' }] : []
    if (sql.includes('FROM ai_message')) {
      const row = state.messages.get(msg)
      return !state.deleted && row && row.owner === owner && row.id === id ? [row] : []
    }
    if (sql.includes('INSERT INTO ai_message')) {
      const [key, owner, id, role, parts, metadata] = args
      if (state.messages.has(key)) return []
      state.messages.set(key, { owner, id, role, parts, metadata })
      return [{ id: key }]
    }
    if (sql.includes('UPDATE ai_message')) {
      state.messages.get(msg).metadata = args[3]
      return []
    }
    assert.fail('未识别写入 ' + sql)
  }
  return { state, query, run: (fn) => fn(query) }
}

test('停止先于认领到达时保留取消记录，重复发送不再生成，状态查询限定账号与会话', async () => {
  const { state, query, run } = db()
  await assert.rejects(cancelRecordedTurn('B', 'chat', 'u', run), { status: 404 })
  assert.equal(state.pending.size, 0)
  for (let i = 0; i < 2; i++) assert.equal(await cancelRecordedTurn('A', 'chat', 'u', run), 'cancelled')
  assert.equal(state.pending.size, 1)
  for (let i = 0; i < 2; i++) assert.equal(await claimTurn(turn, user, 'same', run), 'cancelled')
  assert.equal(state.pending.size, 0)
  assert.equal(await recordedTurnStatus(turn, query), 'cancelled')
  assert.deepEqual(await completeTurn(turn, reply, completed, run), { written: false, turnStatus: 'cancelled' })
  assert.equal(state.messages.size, 1)
  await assert.rejects(recordedTurnStatus({ ...turn, userId: 'B' }, query), { status: 404 })
  await assert.rejects(recordedTurnStatus({ ...turn, id: 'other' }, query), { status: 404 })
  state.deleted = true
  await assert.rejects(recordedTurnStatus(turn, query), { status: 404 })
})

test('检索失败提示可以保存，同为失败终态的重复提交不算写入', async () => {
  const { run } = db()
  await claimTurn(turn, user, 'same', run)
  const save = () => completeTurn(turn, reply, { ...completed, answerStatus: 'failed', turnStatus: 'failed' }, run)
  assert.deepEqual(await save(), { written: true, turnStatus: 'failed' })
  assert.deepEqual(await save(), { written: false, turnStatus: 'failed' })
})

test('生成后即使只有历史依赖被删除，提交也应中止', async () => {
  const { state, run, query } = db()
  await claimTurn(turn, user, 'same', run)
  assert.equal(await recordedTurnStatus(turn, query), 'processing')
  const result = await completeTurn({ ...turn, dependencies: ['v', 'removed'] }, reply, completed, run)
  assert.deepEqual(result, { written: false, turnStatus: 'failed' })
  assert.equal(await recordedTurnStatus(turn, query), 'failed')
  assert.equal(state.messages.size, 1)
})

test('发送时二次核对版本，同轮重复提交不重复生成、不同内容不覆盖原文', async () => {
  const { state, run } = db()
  const digest = fingerprint(input)
  await assert.rejects(claimTurn({ ...turn, userId: 'B' }, user, digest, run), { status: 404 })
  assert.equal(await claimTurn(turn, user, digest, run), undefined)
  assert.equal(await claimTurn(turn, user, digest, run), 'processing')
  await assert.rejects(claimTurn(turn, user, 'other', run), { status: 409 })
  await completeTurn(turn, reply, completed, run)
  assert.equal(await claimTurn(turn, user, digest, run), 'completed')
  assert.equal(state.messages.size, 2)
  state.scope = nextScope(strict, emptyScope(), [], 1)
  await assert.rejects(claimTurn(turn, user, digest, run), { status: 409 })
})

test('停止与完成无论谁先到只有一个结果。删文档、删会话后不落库', async () => {
  for (const first of ['stop', 'finish', 'remove', 'deleteChat', 'switch']) {
    const { state, run, query } = db()
    await claimTurn(turn, user, 'same', run)
    await checkActive(turn, ['v'], query)
    const cancel = () => cancelRecordedTurn('A', 'chat', 'u', run)
    const save = () => completeTurn(turn, reply, completed, run)
    if (first === 'stop') {
      assert.equal(await cancel(), 'cancelled')
      await assert.rejects(checkActive(turn, ['v'], query), { status: 409 })
      assert.equal((await save()).turnStatus, 'cancelled')
    } else if (first === 'remove') {
      state.version = false
      await assert.rejects(checkActive(turn, ['v'], query), { status: 404 })
      assert.equal((await save()).turnStatus, 'failed')
    } else if (first === 'deleteChat') {
      state.deleted = true
      await assert.rejects(save(), { status: 404 })
    } else {
      if (first === 'switch') state.scope = nextScope(strict, emptyScope(), [], 1)
      assert.deepEqual(await save(), { written: true, turnStatus: 'completed' })
      assert.deepEqual(await save(), { written: false, turnStatus: 'completed' })
      assert.equal(await cancel(), 'completed')
      assert.equal(JSON.parse(state.messages.get('r').metadata).scopeRevision, 1)
    }
    assert.equal(state.messages.has('r'), first === 'finish' || first === 'switch')
  }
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
