import './offline.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { convertToModelMessages } from 'ai'

const { createContextLookup } = await import('@/app/ai/server/model-catalog')
const { answerTurn } = await import('@/app/ai/server/answer')
const { estimateMessageTokens, fitToolStep, historyWithin, inputBudget } = await import('@/app/ai/server/context')
const { emptyScope } = await import('@/app/ai/knowledge/server/scope')
const { conversationContext } = await import('@/app/ai/server/history')
const { emptySearch } = await import('@/app/ai/knowledge/search/retrieval')
const { readCandidate, readCitation, restoreCitations } = await import('@/app/ai/knowledge/server/citations')
const { ChatRequestSchema, validateQuestion } = await import('@/app/ai/server/request')

const scope = {
  knowledgeMode: 'mixed',
  scopeRevision: 3,
  baseIds: ['team'],
  bases: [{ id: 'team', name: '私有库' }],
  needsReselection: false
}

test('目录缺少数据时保留默认模型的附件预算，已知窗口优先', () => {
  const model = 'deepseek/deepseek-v4.1-flash-1214'
  const files = Array.from({ length: 20 }, () => ({
    type: 'file',
    mediaType: 'image/png',
    url: 'data:image/png;base64,AA=='
  }))
  const cost = estimateMessageTokens(files)
  assert.equal(inputBudget(model), 12288)
  assert.ok(inputBudget(model, files) >= cost + 1000)
  assert.ok(inputBudget('offline', files) < cost)
  assert.equal(inputBudget(model, files, 8192), 4096)
  assert.equal(inputBudget('new-model', [], 1048576), 1044480)
})

test('普通聊天图片按媒体预留预算，首轮和追问都不按 Base64 长度裁剪，剩余空间不足时保留历史文字', async () => {
  const file = {
    type: 'file',
    mediaType: 'image/png',
    url: 'data:image/png;base64,' + Buffer.alloc(30 * 1024).toString('base64')
  }
  const user = { id: 'u1', role: 'user', parts: [file, { type: 'text', text: '解释截图' }] }
  const reply = { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: '这是报错信息' }] }
  const next = { id: 'u2', role: 'user', parts: [{ type: 'text', text: '怎么排查？' }] }
  const budget = 8000
  assert.equal(estimateMessageTokens([file]), estimateMessageTokens([{ ...file, url: 'data:image/png;base64,AA==' }]))
  assert.ok(estimateMessageTokens(user.parts) < budget)
  const kept = historyWithin([user, reply], emptyScope(), budget - estimateMessageTokens(next.parts))
  assert.deepEqual(kept, [user, reply])
  const input = await convertToModelMessages([...kept, next])
  assert.deepEqual(fitToolStep(input, budget), input)
  const withoutFile = historyWithin([user, reply], emptyScope(), 500)
  assert.equal(withoutFile[0].parts[0].text, '解释截图')
  assert.match(withoutFile[0].parts[1].text, /已省略/)
  assert.equal(user.parts[0], file)
  assert.throws(() => fitToolStep(input.slice(0, 1), 500), /减少附件/)
})

test('多个同轮工具结果共用预算，保留每个调用和对应的结果，空间不足时拒绝超预算请求', () => {
  const messages = [{ role: 'user', content: '对比四份网页资料' }]
  for (let i = 0; i < 4; i++) {
    const id = { toolName: 'web_fetch', toolCallId: 't' + i }
    messages.push(
      { role: 'assistant', content: [{ ...id, type: 'tool-call', input: {} }] },
      { role: 'tool', content: [{ ...id, type: 'tool-result', output: { type: 'text', value: '资料'.repeat(4000) } }] }
    )
  }
  const kept = fitToolStep(messages, 12288)
  assert.ok(estimateMessageTokens(kept) <= 12288)
  assert.equal(kept.length, messages.length)
  assert.equal(kept[0], messages[0])
  for (let i = 2; i < kept.length; i += 2) {
    assert.equal(kept[i - 1].content[0].toolCallId, kept[i].content[0].toolCallId)
    assert.match(kept[i].content[0].output.value, /^资料.+截短/)
  }
  assert.equal(messages[2].content[0].output.value.length, 8000)
  assert.throws(() => fitToolStep(messages, 50), /缩小提问范围/)
})
const turn = { userId: 'A', id: 'conversation', turnId: 'u', scope }
const source = {
  ref: 'K1',
  name: '内部手册.pdf',
  documentId: 'doc',
  versionId: 'v',
  chunkId: 'c',
  page: 8,
  headingPath: '手册',
  text: '私有资料'
}
const web = { url: 'https://public.invalid/article', title: '公开标题', snippet: '公开摘要' }
const params = {
  budget: 12288,
  turn,
  question: '内部方案如何结合网页？',
  publicQuery: '公开信息',
  model: 'offline',
  messageId: 'answer',
  history: []
}
function ready() {
  const selected = {
    documentId: 'doc',
    versionId: 'v',
    chunkId: 'c',
    page: 8,
    name: source.name,
    headingPath: '手册',
    score: 0.8,
    keywordScore: 0.2,
    selected: true,
    reason: '已送入上下文',
    ref: 'K1'
  }
  return {
    status: 'ready',
    selected: [source],
    report: {
      estimatedTokens: 20,
      elapsedMs: 123,
      items: [selected, { ...selected, chunkId: 'rejected', selected: false, reason: '内容重复', ref: undefined }]
    },
    preview: [{ ...selected, text: '私有资料' }]
  }
}
const fail = () => assert.fail('禁止调用此服务')
function pair(index, version = 'v', scopeRevision = 3) {
  const base = { turnId: 'u' + index, turnStatus: 'completed', knowledgeMode: 'mixed', scopeRevision }
  return [
    { id: base.turnId, role: 'user', parts: [{ type: 'text', text: '此前问题' + index }], metadata: base },
    {
      id: 'a' + index,
      role: 'assistant',
      parts: [{ type: 'text', text: '旧回答不得成为事实' }],
      metadata: {
        ...base,
        documentVersionIds: [version],
        answerStatus: 'answered',
        citations: [{ documentId: 'doc', chunkId: 'c', versionId: version }]
      }
    }
  ]
}
function historyStore() {
  const rows = new Map()
  const calls = []
  const key = ({ turn, throughId, sourceKey, versionIds }) =>
    JSON.stringify([turn.id, turn.userId, turn.scope.scopeRevision, throughId, sourceKey, versionIds])
  return {
    calls,
    async active(turn, ids) {
      return turn.userId === 'A' ? ids.filter((id) => id !== 'deleted') : []
    },
    async titles(turn, refs) {
      return new Map(refs.map((ref) => [ref, source.name]))
    },
    async read(request) {
      return rows.get(key(request))
    },
    async save(request, content) {
      calls.push(request)
      rows.set(key(request), content)
    }
  }
}
async function run(parts = ['内文[K1]。网页[W', '1]。'], overrides = {}, input = params) {
  let saved
  const events = [],
    queries = [],
    privateCalls = [],
    prompts = []
  await answerTurn({ write: (e) => events.push(e) }, input, {
    ordinary: fail,
    searchWeb: async (...args) => {
      queries.push(args)
      return [web]
    },
    historyStore: historyStore(),
    search: async (args) => {
      privateCalls.push(args)
      return ready()
    },
    check: async () => {},
    generate: async function* (prompt, onUsage) {
      prompts.push(JSON.parse(prompt.prompt))
      yield* parts
      onUsage({ inputTokens: 81, outputTokens: 13 })
    },
    save: async (_, reply, metadata) => {
      saved = { reply, metadata }
      return metadata
    },
    ...overrides
  })
  return { saved, meta: events.at(-1).messageMetadata, queries, privateCalls, prompts }
}

test('上一轮只用同库问题和有效引用标题补全，公开服务只收到用户确认词，网页独立编号', async () => {
  const result = await run(
    undefined,
    {},
    { ...params, history: [...pair(1), ...pair(2, 'deleted'), ...pair(3, 'v', 2)] }
  )
  assert.deepEqual(result.queries, [['公开信息']])
  assert.deepEqual(result.privateCalls[0].previous, { text: '此前问题1', titles: [source.name] })
  assert.doesNotMatch(JSON.stringify(result.prompts), /旧回答|此前问题2|此前问题3/)
  assert.equal(result.prompts[0].web[0].ref, 'W1')
  assert.equal(result.prompts[0].sources[0].page, 8)
  assert.equal(result.saved.reply.parts[0].text, '内文〔1〕。网页〔网1〕。')
  assert.match(result.meta.notice, /1 段库内原文.*未覆盖/)
  assert.doesNotMatch(result.prompts[0].notice, /未覆盖/)
  assert.equal(result.meta.webSources[0].url, web.url)
  assert.equal(result.meta.citations[0].page, 8)
  assert.equal(result.meta.usageDetails.inputTokens, 81)
  assert.equal(result.meta.usageDetails.outputTokens, 13)
  assert.ok(result.meta.usageDetails.documents > 0 && result.meta.usageDetails.web > 0)
  assert.equal(result.saved.metadata.retrieval.elapsedMs, 123)
  assert.deepEqual(
    result.meta.retrieval.items.map((i) => i.selected),
    [true, false]
  )
  assert.doesNotMatch(JSON.stringify(result.saved.metadata), /私有资料|公开摘要|内部手册|此前问题|公开信息/)
})

test('跳过搜索本轮不出网，严格模式拒绝公开词，越界及空白输入在建流之前被拒绝', async () => {
  const request = {
    id: 'chat',
    message: { id: 'u', role: 'user', parts: [{ type: 'text', text: '问题' }] },
    date: '2026-01-01 01:02:03',
    timestamp: 100,
    model: 'offline',
    scopeRevision: 3,
    userTools: { enableWebSearch: true }
  }
  for (const publicQuery of ['   ', 'x'.repeat(201)])
    assert.equal(ChatRequestSchema.safeParse({ ...request, publicQuery }).success, false)
  const parsed = ChatRequestSchema.parse({ ...request, publicQuery: ' 查询词 ' })
  assert.equal(parsed.publicQuery, '查询词')
  assert.throws(() => validateQuestion(parsed, { ...scope, knowledgeMode: 'strict' }), { status: 400 })
  const skipped = await run(['私有[K1]'], { searchWeb: fail }, { ...params, publicQuery: undefined })
  assert.deepEqual(skipped.meta.webSources, [])
  assert.equal(skipped.meta.knowledgeMode, 'mixed')
  const forged = await run(['网页[W3]'])
  assert.equal(forged.meta.answerStatus, 'unverified')
})

test('只显示本轮实际引用的网页，跳过第一条后仍能核对网页编号', async () => {
  const result = await run(['引用第二条[W2]。'], { searchWeb: async () => [{ ...web, title: '未引用网页' }, web] })
  assert.deepEqual(result.saved.metadata.webSources, [{ url: web.url, title: web.title, order: 2 }])
  assert.equal(result.saved.reply.parts[0].text, '引用第二条〔网2〕。')
  const invalid = await run(['未核实[W1][K9]'])
  assert.deepEqual(invalid.meta.webSources, [])
})

test('网页与库内服务分别失败时明确提示，无结果或澄清时不空调模型', async () => {
  const webDown = await run(['库内[K1]'], {
    searchWeb: async () => {
      throw new Error('private failure')
    }
  })
  assert.match(webDown.meta.notice, /公开搜索暂不可用/)
  assert.equal(webDown.meta.answerStatus, 'answered')
  assert.deepEqual(webDown.meta.webSources, [])
  const onlyWeb = await run(['仅网页[W1]'], { search: async () => emptySearch('ready') })
  assert.match(onlyWeb.meta.notice, /所选库未找到依据/)
  assert.doesNotMatch(onlyWeb.meta.notice, /未覆盖/)
  assert.equal(onlyWeb.meta.answerStatus, 'answered')
  assert.deepEqual(onlyWeb.meta.citations, [])
  const privateDown = await run(['网页信息[W1]'], {
    search: async () => {
      throw new Error('private failure')
    }
  })
  assert.match(privateDown.meta.notice, /资料检索失败/)
  assert.doesNotMatch(privateDown.meta.notice, /private failure/)
  const nothing = await run([], {
    search: async () => emptySearch('ready', '请指明两份文档'),
    searchWeb: async () => [],
    generate: fail
  })
  assert.match(nothing.saved.reply.parts[0].text, /请指明/)
  assert.match(nothing.meta.notice, /没有可用的公开搜索结果/)
})

test('文档与会话隔离的早期话题摘要可以复用。关闭、删除、切库、缓存异常时不用旧内容', async () => {
  const earlier = Array.from({ length: 6 }, (_, i) => pair(i, i === 0 ? 'old' : 'v')).flat()
  const store = historyStore()
  const first = await conversationContext(turn, earlier, store)
  assert.match(first.summary, /此前问题0/)
  assert.doesNotMatch(first.summary, /旧回答/)
  assert.deepEqual(store.calls[0].versionIds, ['old', 'v'])
  assert.equal(store.calls[0].throughId, 'a2')
  const next = await conversationContext(turn, [...earlier, ...pair(6)], store)
  assert.equal(next.summary, first.summary)
  assert.equal(store.calls.length, 1)
  const { prompts, meta } = await run(undefined, { historyStore: store }, { ...params, history: earlier })
  assert.equal(prompts[0].summary, first.summary)
  assert.ok(meta.usageDetails.summary > 0)
  const deleted = await conversationContext(turn, earlier, { ...store, active: async () => ['v'] })
  assert.equal(deleted.summary, '')
  assert.equal((await conversationContext({ ...turn, userId: 'B' }, earlier, store)).history.length, 0)
  assert.equal(
    (await conversationContext({ ...turn, scope: { ...scope, scopeRevision: 4 } }, earlier, store)).history.length,
    0
  )
  const outage = await conversationContext(turn, earlier, {
    ...store,
    read: async () => {
      throw Error('unavailable')
    }
  })
  assert.equal(outage.summary, '')
  assert.equal(outage.history.length, 6)
})

test('回放从保存的排名恢复标签，未选候选只通过本人当轮报告回看，删除后返回 404', async () => {
  const { saved } = await run()
  const row = { role: 'assistant', metadata: JSON.stringify(saved.metadata) }
  let deleted = false
  const query = async (sql, args) => {
    if (sql.includes('SELECT m.metadata')) return args[0] === 'reply' && args[1] === 'A' ? [row] : []
    if (args[0] !== 'A' || deleted) return []
    if (sql.includes('ANY($2')) return [source, { ...source, chunkId: 'rejected', paragraph: 7, page: null }]
    if (args[1] !== 'doc' || args[2] !== 'v' || args[4] !== 'reply' || args[5] !== row.metadata) return []
    return [{ text: args[3], name: source.name, page: 8, outdated: true }]
  }
  const history = [{ ...row }]
  await restoreCitations(query, 'A', history)
  const replay = JSON.parse(history[0].metadata)
  assert.equal(replay.retrieval.items[1].paragraph, 7)
  assert.equal(replay.retrieval.items[1].selected, false)
  assert.equal(replay.retrieval.items[1].score, 0.8)
  assert.equal(replay.citations[0].page, 8)
  assert.equal((await readCandidate('A', 'reply', 'rejected', query)).outdated, true)
  assert.equal((await readCitation('A', 'reply', 'K1', query)).text, 'c')
  for (const args of [
    ['B', 'reply', 'c'],
    ['A', 'another', 'c'],
    ['A', 'reply', 'not-selected-or-recalled']
  ])
    await assert.rejects(readCandidate(...args, query), { status: 404 })
  deleted = true
  await assert.rejects(readCandidate('A', 'reply', 'c', query), { status: 404 })
  await restoreCitations(query, 'A', history)
  assert.equal(JSON.parse(history[0].metadata).retrieval.items[0].name, '来源不可用')
})

test('服务端只读取公开目录，一次并发请求共享所有窗口，刷新失败保留上次结果', async () => {
  let now = 0
  let count = 0
  const lookup = createContextLookup(
    async (url, options) => {
      count++
      assert.equal(url, 'https://ai-gateway.vercel.sh/v1/models')
      assert.equal(options.headers, undefined)
      if (count === 2) throw new Error('offline')
      return Response.json({
        data: [
          { id: 'a', context_window: 8192, max_tokens: 1024 },
          { id: 'b', context_window: count === 1 ? 65536 : 32768 },
          { id: 'other', context_window: 0 },
          { id: 'bad', context_window: '8192' }
        ]
      })
    },
    () => now
  )
  assert.deepEqual(await Promise.all([lookup('a'), lookup('b')]), [8192, 65536])
  for (const id of ['other', 'bad', 'unknown']) assert.equal(await lookup(id), undefined)
  assert.equal(count, 1)
  now += 3_600_001
  assert.equal(await lookup('b'), 65536)
  assert.equal(await lookup('b'), 65536)
  assert.equal(count, 2)
  now += 60_001
  assert.equal(await lookup('b'), 32768)
})

test('模型目录首次获取失败时使用保守窗口，不连续请求', async () => {
  let calls = 0
  const lookup = createContextLookup(async () => {
    calls++
    return new Response(null, { status: 503 })
  })
  assert.equal(inputBudget('offline', [], await lookup('offline')), 12288)
  assert.equal(await lookup('another'), undefined)
  assert.equal(calls, 1)
})

test('选库历史必须有已完成且轮次标识一致的问答，切库前的迟到回复不会配到新问题', async () => {
  const [first, late] = pair(1, 'v', 2)
  const [current, reply] = pair(2)
  const [third, incomplete] = pair(3)
  delete incomplete.metadata.turnStatus
  const [fourth, missingId] = pair(4)
  delete missingId.metadata.turnId
  const { history } = await conversationContext(
    turn,
    [first, current, late, reply, third, incomplete, fourth, missingId],
    historyStore()
  )
  assert.deepEqual(
    history.map((row) => row.id),
    ['u2', 'a2']
  )
})
