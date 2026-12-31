import './paths.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { asSchema } from 'ai'

const { getChatTools } = await import('@/app/api/chat/tools')
const { chatPrompt } = await import('@/app/api/chat/prompts')
const { createTurnSources } = await import('@/app/api/chat/tools/sources')
const { estimateMessageTokens, fitToolStep } = await import('@/app/api/chat/context')
const { emptyScope } = await import('@/app/ai/knowledge/types')

test('聊天提示的固定前缀不随选库和联网变化，末尾只列出实际可用的工具名', async () => {
  const common = chatPrompt({})
  assert.doesNotMatch(common, /当前时间|时间戳|知识库|查库|不要输出外部图片或链接|引用[^。]*编号/)
  for (const [baseId, web, expected] of [
    [null, false, []],
    [null, true, ['web_search', 'web_fetch']],
    ['a', false, ['search_knowledge']],
    ['a', true, ['web_search', 'web_fetch', 'search_knowledge']]
  ]) {
    const turn = { id: 'c', userId: 'u', turnId: 't', scope: { ...emptyScope(), baseId } }
    const tools = getChatTools(turn, web, createTurnSources(), new AbortController())
    const names = Object.keys(tools)
    assert.ok(names.includes('github_get_commit'))
    assert.deepEqual(names.filter((name) => !name.startsWith('github_')).sort(), expected.sort())
    const prompt = chatPrompt(tools)
    assert.equal(prompt, `${common}\n可用工具有 ${names.sort().join('、')}。`)
    assert.equal(chatPrompt(Object.fromEntries(Object.entries(tools).reverse())), prompt)
    if (baseId) {
      const search = tools.search_knowledge
      assert.equal(search.inputSchema.safeParse({}).success, false)
      assert.equal(search.inputSchema.safeParse({ query: '主题', baseId: 'other' }).success, false)
      assert.deepEqual(search.inputSchema.parse({ query: ' 主题 ' }), { query: '主题' })
      assert.match(search.description, /\[K\d+\]/)
      const schema = await asSchema(search.inputSchema).jsonSchema
      assert.match(schema.properties.query.description, /上下文.*术语.*编号/)
    }
    if (web) {
      assert.match(tools.web_search.description, /\[W\d+\]/)
      assert.match(tools.web_fetch.description, /\[W\d+\]/)
    }
  }
})

const { emptySearch } = await import('@/app/api/knowledge/search/retrieval')

test('模型收到全库可检索文档数，按本次片段的文档 ID 去重，不向页面或模型暴露内部 ID', async () => {
  const { buildSearchReport, rankPassages } = await import('@/app/api/knowledge/search/retrieval')
  const documents = ['A', 'B', 'C'].map((id) => ({ id, versionId: 'v' + id, name: '同名.pdf', totalChunks: 3 }))
  const hits = [documents[0], documents[0], documents[1]].map((doc, i) => ({
    documentId: doc.id,
    versionId: doc.versionId,
    name: doc.name,
    chunkId: 'chunk' + i,
    headingPath: '',
    text: '资料' + i,
    vectorRank: i + 1,
    vector: [Number(i === 0), Number(i === 1), Number(i === 2)],
    score: 0.9 - i * 0.1,
    keywordScore: 0
  }))
  const sources = createTurnSources()
  const search = (toolCallId, rows, targets) => {
    const result = buildSearchReport(rankPassages(rows, { targetIds: targets }), documents, targets, 5)
    const output = sources.addKnowledge(toolCallId, result)
    assert.deepEqual(output, { status: 'ready', count: rows.length })
    const { value } = sources.toModelOutput({ toolCallId, output })
    assert.doesNotMatch(value, /documentId|versionId|chunkId/)
    const { totalDocuments, matchedDocuments } = JSON.parse(value)
    return { totalDocuments, matchedDocuments }
  }
  assert.deepEqual(search('both', hits, ['A', 'B']), { totalDocuments: 3, matchedDocuments: 2 })
  assert.deepEqual(search('one', hits.slice(0, 2)), { totalDocuments: 3, matchedDocuments: 1 })
})

test('裁剪后模型仍能区分问题向量化限流、后续跳过和普通失败，保留已交付的报告和引用', async () => {
  const { buildSearchReport, rankPassages } = await import('@/app/api/knowledge/search/retrieval')
  const sources = createTurnSources()
  const turn = { id: 'c', userId: 'u', turnId: 't', scope: { ...emptyScope(), baseId: 'a' } }
  const { search_knowledge: search } = getChatTools(turn, false, sources, new AbortController())
  const part = (toolCallId, output) => ({
    type: 'tool-result',
    toolName: 'search_knowledge',
    toolCallId,
    output: search.toModelOutput({ toolCallId, output })
  })
  const hit = {
    documentId: 'd',
    versionId: 'v',
    chunkId: 'c',
    name: '手册',
    headingPath: '',
    text: '年假规定',
    vectorRank: 1,
    vector: [1],
    score: 0.9,
    keywordScore: 0
  }
  const result = buildSearchReport(rankPassages([hit]), [], undefined, 5)
  const first = part('a', sources.addKnowledge('a', result))
  sources.recordStep([{ role: 'tool', content: [first] }])
  const report = sources.retrieval
  assert.equal(sources.knowledge[0].ref, 'K1')

  const failed = sources.addKnowledge('b', emptySearch('failed'))
  const limited = sources.addKnowledgeLimit('c', 'rate_limited')
  const skipped = sources.addKnowledgeLimit('d', 'skipped')
  assert.deepEqual(limited, { status: 'rate_limited', count: 0 })
  assert.deepEqual(skipped, { status: 'skipped', reason: 'prior_rate_limit', count: 0 })
  const content = [part('b', failed), part('c', limited), part('d', skipped)]
  const expected = [
    { status: 'failed', passages: [] },
    {
      status: 'rate_limited',
      httpStatus: 429,
      stage: 'query_embedding',
      retryableThisTurn: false,
      notice: '问题向量化请求收到 HTTP 429，检索因限流未完成，尚未查询知识库片段。',
      passages: []
    },
    {
      status: 'skipped',
      reason: 'prior_rate_limit',
      previousHttpStatus: 429,
      retryableThisTurn: false,
      notice: '本轮此前的问题向量化请求收到 HTTP 429，本次检索未执行。',
      passages: []
    }
  ]
  const values = (parts) => parts.map(({ output }) => JSON.parse(output.value))
  assert.deepEqual(values(content), expected)
  const web = sources.addWeb('w', [{ url: 'https://example.org', content: '网页'.repeat(2000) }])
  const page = { ...part('w', web), toolName: 'web_fetch' }
  const fitted = fitToolStep([{ role: 'tool', content: [...content, page] }], 600)
  assert.equal(JSON.parse(fitted[0].content.at(-1).output.value).truncated, true)
  assert.deepEqual(values(fitted[0].content.slice(0, 3)), expected)
  sources.recordStep(fitted)
  assert.deepEqual(sources.retrieval, report)
  assert.deepEqual(
    sources.knowledge.map(({ ref }) => ref),
    ['K1']
  )
})

test('同轮多次查库的原因各自保留，后续裁剪至空也不改变原有入选结果', async () => {
  const { buildSearchReport, rankPassages } = await import('@/app/api/knowledge/search/retrieval')
  const sources = createTurnSources()
  const hit = {
    documentId: 'd',
    versionId: 'v',
    chunkId: 'c',
    name: '手册',
    headingPath: '',
    text: '年假'.repeat(800),
    vectorRank: 1,
    vector: [1],
    score: 0.9,
    keywordScore: 0
  }
  const documents = [{ id: 'd', name: '手册', versionId: 'v', totalChunks: 1 }]
  const add = (id, hits, budget) =>
    sources.addKnowledge(id, buildSearchReport(rankPassages(hits, { budget }), documents, undefined, 5))
  const outputs = [add('a', [hit], 6000), add('b', [{ ...hit, score: 0.1 }], 0), add('c', [hit], 0)]
  assert.deepEqual(outputs, [
    { status: 'ready', count: 1 },
    { status: 'ready', count: 0, reason: 'no_match' },
    { status: 'ready', count: 0, reason: 'context_budget' }
  ])
  const content = ['a', 'b', 'c'].map((toolCallId, i) => ({
    type: 'tool-result',
    toolName: 'search_knowledge',
    toolCallId,
    output: sources.toModelOutput({ toolCallId, output: outputs[i] })
  }))
  const fitted = fitToolStep([{ role: 'tool', content }], 500, sources.countDocuments)
  const results = fitted[0].content.map(({ output }) => JSON.parse(output.value))
  assert.deepEqual(results, [
    { status: 'ready', totalDocuments: 1, matchedDocuments: 0, truncated: true, passages: [] },
    { status: 'ready', totalDocuments: 1, matchedDocuments: 0, reason: 'no_match', passages: [] },
    { status: 'ready', totalDocuments: 1, matchedDocuments: 0, reason: 'context_budget', passages: [] }
  ])
  sources.recordStep(fitted)
  assert.deepEqual(sources.knowledge, [])
  assert.deepEqual(outputs[0], { status: 'ready', count: 1 })
})

test('同一步查库和网页超出模型窗口时只交付完整条目，来源和版本以实际交付为准', async () => {
  const { buildSearchReport, rankPassages } = await import('@/app/api/knowledge/search/retrieval')
  const sources = createTurnSources()
  sources.remainingTokens = 4000
  const hits = ['A', 'B'].map((id, index) => ({
    documentId: id,
    name: id,
    versionId: 'v' + id,
    chunkId: id,
    headingPath: '',
    text: '规定'.repeat(300) + id,
    vectorRank: index + 1,
    vector: [1],
    score: 0.9,
    keywordScore: 0
  }))
  const documents = hits.map(({ documentId, name, versionId }) => ({ id: documentId, name, versionId, totalChunks: 1 }))
  const kb = sources.addKnowledge('k', buildSearchReport(rankPassages(hits), documents, undefined, 5))
  const pages = hits.map(({ name, text }) => ({ url: 'https://example.org/' + name, content: text }))
  const web = sources.addWeb('w', pages)
  const calls = [
    { toolName: 'search_knowledge', toolCallId: 'k' },
    { toolName: 'web_fetch', toolCallId: 'w' }
  ]
  const messages = [
    { role: 'user', content: '查手册并对照网站' },
    { role: 'assistant', content: calls.map((call) => ({ ...call, type: 'tool-call', input: {} })) },
    {
      role: 'tool',
      content: calls.map((call, index) => ({
        ...call,
        type: 'tool-result',
        output: sources.toModelOutput({ ...call, output: [kb, web][index] })
      }))
    }
  ]
  const fitted = fitToolStep(messages, 1800, sources.countDocuments)
  assert.ok(estimateMessageTokens(fitted) <= 1800)
  const [knowledge, online] = fitted.at(-1).content.map((part) => JSON.parse(part.output.value))
  assert.equal(knowledge.status, 'ready')
  assert.equal(knowledge.totalDocuments, 2)
  assert.equal(knowledge.matchedDocuments, 1)
  assert.equal(online.matchedDocuments, undefined)
  assert.deepEqual(
    knowledge.passages.map((item) => item.text),
    [hits[0].text]
  )
  assert.deepEqual(
    online.results.map((item) => item.content),
    [pages[0].content]
  )
  sources.recordStep(fitted)
  assert.deepEqual(sources.versionIds, ['vA'])
  assert.deepEqual(
    sources.web.map((page) => page.url),
    [pages[0].url]
  )
  assert.deepEqual(
    sources.retrieval.items.map((item) => item.selected),
    [true, false]
  )
  assert.equal(sources.retrieval.items[1].ref, undefined)
  assert.ok(sources.webTokens >= 600 && sources.webTokens < 1200)
  assert.ok(sources.retrieval.estimatedTokens >= 600 && sources.retrieval.estimatedTokens < 1200)
})

test('比较对象不明确时提示澄清，只有实际查询后才显示检索报告和零命中', () => {
  const sources = createTurnSources()
  assert.equal(sources.retrieval, undefined)
  for (const status of ['empty', 'indexing', 'failed']) {
    const output = sources.addKnowledge(status, emptySearch(status))
    assert.deepEqual(output, { status, count: 0 })
    const model = JSON.parse(sources.toModelOutput({ toolCallId: status, output }).value)
    assert.equal(model.totalDocuments, status === 'empty' ? 0 : undefined)
    assert.equal(model.matchedDocuments, status === 'empty' ? 0 : undefined)
    assert.equal(sources.retrieval, undefined)
  }
  const output = sources.addKnowledge('q1', emptySearch('ready', '请指明要比较的两份文件。', 8))
  assert.deepEqual(output, { status: 'clarification', count: 0 })
  assert.equal(sources.retrieval, undefined)
  const turn = { id: 'c', userId: 'u', turnId: 't', scope: { ...emptyScope(), baseId: 'a' } }
  const { search_knowledge: search } = getChatTools(turn, false, sources, new AbortController())
  const answer = JSON.parse(search.toModelOutput({ toolCallId: 'q1', output }).value)
  assert.equal(answer.clarification, '请指明要比较的两份文件。')
  assert.equal(answer.status, 'clarification')
  assert.equal(answer.reason, undefined)
  assert.equal(answer.matchedDocuments, undefined)
  assert.deepEqual(answer.passages, [])
  assert.deepEqual(sources.addKnowledge('q2', emptySearch('ready', undefined, 12)), { status: 'ready', count: 0 })
  assert.deepEqual(sources.retrieval, { items: [], elapsedMs: 12, estimatedTokens: 0 })
  sources.addKnowledge('q3', emptySearch('ready', '请选择两份不同的文档进行比较。', 3))
  assert.deepEqual(sources.retrieval, { items: [], elapsedMs: 12, estimatedTokens: 0 })
})

test('跨查询复用段落编号并累计用量，所有入选版本都受保护，公开结果与候选清单不含原文', async () => {
  const { buildSearchReport, rankPassages } = await import('@/app/api/knowledge/search/retrieval')
  const hits = ['A', 'B', 'C'].map((id, i) => ({
    documentId: id,
    name: id + '.txt',
    versionId: 'v' + id,
    chunkId: 'chunk' + id,
    headingPath: '',
    text: '内部原文' + id,
    vectorRank: i + 1,
    vector: [1],
    score: 0.9,
    keywordScore: 0
  }))
  const sources = createTurnSources()
  const first = buildSearchReport(rankPassages(hits.slice(0, 2)), [], undefined, 10)
  const second = buildSearchReport(rankPassages(hits.slice(1)), [], undefined, 20)
  const firstOutput = sources.addKnowledge('q1', first)
  const { citationStream, linkCitations } = await import('@/app/ai/knowledge/citation-text')
  const webOutput = sources.addWeb('web', [{ url: 'https://example.org/a' }])
  assert.deepEqual(sources.versionIds, [])
  sources.recordStep([
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'q1',
          output: sources.toModelOutput({ toolCallId: 'q1', output: firstOutput })
        },
        {
          type: 'tool-result',
          toolCallId: 'web',
          output: sources.toModelOutput({ toolCallId: 'web', output: webOutput })
        }
      ]
    }
  ])
  const refs = citationStream(sources)
  refs.write('先找到 A [K1] [W1]，还要查一项。')
  const output = sources.addKnowledge('q2', second)
  const result = sources.toModelOutput({ toolCallId: 'q2', output })
  sources.recordStep([{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'q2', output: result }] }])
  refs.startStep()
  const text = refs.write('最终依据是 C [K3]。', true)
  assert.equal(text, '最终依据是 C 〔1〕。')
  assert.equal(linkCitations(text, refs.citations), '最终依据是 C [〔1〕](#source-K3)。')
  assert.deepEqual(
    refs.citations.map((c) => c.chunkId),
    ['chunkC']
  )
  assert.deepEqual(refs.webSources, [])
  assert.deepEqual(output, { status: 'ready', count: 2 })
  assert.deepEqual(sources.versionIds, ['vA', 'vB', 'vC'])
  assert.deepEqual(
    sources.retrieval.items.map((item) => item.ref),
    ['K1', 'K2', 'K3']
  )
  assert.equal(sources.retrieval.elapsedMs, 30)
  assert.equal(sources.retrieval.estimatedTokens, first.report.estimatedTokens + second.report.estimatedTokens)
  assert.doesNotMatch(JSON.stringify(sources.retrieval), /内部原文/)
  const answer = JSON.parse(result.value)
  assert.deepEqual(
    answer.passages.map((p) => [p.ref, p.text]),
    [
      ['K2', '内部原文B'],
      ['K3', '内部原文C']
    ]
  )
  assert.equal('versionId' in answer.passages[0], false)
})

test('同轮每次检索和建流都从第一次退避开始，前一次等待不占后一次的次数或时间', async () => {
  const { retryBudget, retryDecision } = await import('@/lib/rate-limit')
  const { searchRetry } = await import('@/app/api/chat/tools/knowledge')
  const { streamRetry } = await import('@/app/api/chat/chat')
  for (const policy of [searchRetry, streamRetry]) {
    const { maxRetries } = policy
    assert.equal(maxRetries, 5)
    const first = { attempt: 1, maxRetries, remainingMs: retryBudget(policy), random: 0 }
    assert.deepEqual(retryDecision({ ...first, hintMs: 27_000 }), { delayMs: 27_000 })
    const next = { attempt: 1, maxRetries, remainingMs: retryBudget(policy), random: 0 }
    assert.deepEqual(retryDecision(next), { delayMs: 6000 })
    assert.deepEqual(retryDecision({ ...next, hintMs: 60_000 }), { delayMs: 60_000 })
    assert.deepEqual(retryDecision({ ...next, attempt: 2, remainingMs: next.remainingMs - 60_000, hintMs: 60_000 }), {
      delayMs: 60_000
    })
    assert.deepEqual(retryDecision({ ...next, attempt: 5 }), { delayMs: 26_000 })
    assert.deepEqual(retryDecision({ ...next, attempt: 6 }), { stop: 'retries_exhausted' })
  }
})

test('多步回答用量按整轮相加，未提交或明确拒绝的调用不计，已提交但缺用量时不能把部分数字当总数', async () => {
  const { answerUsage } = await import('@/app/api/chat/model')
  const first = { inputTokens: 100, outputTokens: 7 }
  const second = { inputTokens: 300, outputTokens: 20 }
  assert.deepEqual(answerUsage(2, [first, second]), { inputTokens: 400, outputTokens: 27, totalTokens: 427 })
  assert.equal(answerUsage(0, []).totalTokens, undefined)
  assert.equal(answerUsage(1, [first]).totalTokens, 107)
  assert.equal(answerUsage(2, [first]).totalTokens, undefined)
  assert.equal(answerUsage(2, [first, { inputTokens: 70 }]).totalTokens, undefined)
  assert.equal(answerUsage(2, [first, { ...second, inputTokens: NaN }]).totalTokens, undefined)
})

test('导入暂停时模型和页面都提示继续导入，不归因于本次限流或零命中', async () => {
  const { retrievalStatus } = await import('@/app/ai/knowledge/retrieval-status')
  const sources = createTurnSources()
  const output = sources.addKnowledge('paused', emptySearch('paused'))
  const result = JSON.parse(sources.toModelOutput({ toolCallId: 'paused', output }).value)
  assert.deepEqual(result, { status: 'paused', notice: '导入已暂停，请到知识库继续导入', passages: [] })
  assert.equal(sources.retrieval, undefined)
  assert.deepEqual(retrievalStatus('output-available', output), { title: result.notice, badge: '已暂停' })
})
