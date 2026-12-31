import './paths.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { prepareSearch, emptySearch, rankPassages, buildSearchReport } =
  await import('@/app/api/knowledge/search/retrieval')
const { tokenize } = await import('@/app/api/knowledge/search/profile')
const documents = [
  { id: 'd0', versionId: 'v0', name: '员工手册.pdf', totalChunks: 1 },
  { id: 'd1', versionId: 'v1', name: '新版员工手册.pdf', totalChunks: 1 }
]

function hit(id, overrides = {}) {
  return {
    documentId: 'd' + id,
    versionId: 'v' + id,
    chunkId: 'c' + id,
    name: '资料' + id + '.md',
    headingPath: '说明',
    text: '资料正文' + id,
    vector: [1, 0],
    vectorRank: id + 1,
    score: 0.8,
    keywordScore: 0,
    ...overrides
  }
}

test('检索测试沿用排名的归一化得分和原始分片序号，不增加历史消息字段', () => {
  const ranked = rankPassages([
    hit(0, { ordinal: 38, score: 0.8, keywordScore: 8 }),
    hit(1, { ordinal: 5, score: 0.6, keywordScore: 2, keywordRank: 1 })
  ])
  const [first, second] = ranked.preview
  assert.equal(first.ordinal, 5)
  assert.ok(Math.abs(first.relevance - ((0.7 * 0.6) / 0.8 + 0.3)) < 1e-10)
  assert.equal(first.ref, 'K1')
  assert.equal(second.ordinal, 38)
  assert.equal(second.relevance, 0.7)
  assert.equal('ordinal' in ranked.items[0], false)
  assert.equal('relevance' in ranked.items[0], false)
})

test('中文和技术标识符分词', () => {
  const terms = tokenize('搜索 Ｅ-２０４，api.search、v1.2.3')
  for (const term of ['搜索', 'e-204', 'api.search', 'v1.2.3']) assert.ok(terms.includes(term))
})

test('只过滤关键词里的口语和疑问词，保留完整查询和技术标识符', () => {
  const query = '请问 Java 里有哪些命名规范？'
  const search = prepareSearch(query, [])
  assert.equal(search.question, query)
  assert.deepEqual(search.terms, ['java', '命名', '规范'])
  assert.deepEqual(prepareSearch('请帮我看看 Ｅ-２０４ 怎么办？', []).terms, ['e-204'])
  assert.deepEqual(prepareSearch('这个知识库里都有什么？', []).terms, tokenize('知识库'))
})

test('否定和限制条件保留在查询关键词中', () => {
  for (const word of ['不得', '不能', '禁止', '必须']) {
    assert.ok(prepareSearch(`哪些 SQL 操作${word}使用？`, []).terms.includes(word))
  }
  assert.notDeepEqual(prepareSearch('可以使用索引吗？', []).terms, prepareSearch('不可以使用索引吗？', []).terms)
})

test('保留技术术语中的比较、对比、一次和差异', () => {
  for (const topic of ['比较运算符', '对比度', '一次性密码', '差异备份']) {
    assert.deepEqual(prepareSearch(`什么是${topic}？`, []).terms, tokenize(topic))
  }
  const query = '对比《员工手册》和《新版员工手册》的比较运算符'
  assert.deepEqual(prepareSearch(query, documents).terms, ['对比', ...tokenize('比较运算符')])
})

test('比较同库两份文档时，向量使用完整查询，关键词排除文件名并保留比较用语', () => {
  for (const [query, terms] of [
    ['对比《员工手册》和《新版员工手册.pdf》的年假', ['对比', '年假']],
    ['比较“员工手册”和“新版员工手册”的年假', ['比较', '年假']],
    ['《员工手册》和《新版员工手册》的年假有什么区别？', ['年假', '区别']]
  ]) {
    const search = prepareSearch(query, documents)
    assert.equal(search.question, query)
    assert.deepEqual(search.targetIds, ['d0', 'd1'])
    assert.deepEqual(search.terms, terms)
  }
})

test('资料未就绪或需要明确比较对象时，报告保留原因和已用时间', () => {
  const { clarification } = prepareSearch('比较两份文档的年假', documents)
  assert.match(clarification, /两份文档名称/)
  const result = emptySearch('ready', clarification, 42)
  assert.equal(result.clarification, clarification)
  assert.deepEqual(result.report, { items: [], estimatedTokens: 0, elapsedMs: 42 })
  for (const status of ['empty', 'indexing', 'failed']) {
    const unavailable = emptySearch(status, undefined, 25)
    assert.equal(unavailable.status, status)
    assert.equal(unavailable.report.elapsedMs, 25)
  }
})

test('只有排序后零入选才说明原因，预算再小也不把低相关候选算成上下文不足', () => {
  const low = hit(0, { score: 0.2 })
  const relevant = hit(1, { score: 0.2, keywordRank: 1, keywordScore: 0.5 })
  const report = (hits, budget) => buildSearchReport(rankPassages(hits, { budget }), documents, undefined, 1)
  assert.equal(report([], 0).reason, 'no_match')
  assert.equal(report([low], 0).reason, 'no_match')
  const limited = report([low, relevant], 0)
  assert.equal(limited.status, 'ready')
  assert.equal(limited.reason, 'context_budget')
  assert.equal(limited.preview.length, 2)
  assert.equal(limited.selected.length, 0)
  assert.equal(report([relevant, hit(0, { text: '长文'.repeat(5000) })], 6000).reason, undefined)
  assert.equal(emptySearch('ready', '请明确文档').reason, undefined)
})

test('同一文件的两种写法不能当作两份资料比较', () => {
  const result = prepareSearch('对比《员工手册》和《员工手册.pdf》的年假', documents)
  assert.match(result.clarification, /两份不同的文档/)
})

test('同库比较保留内容相同的两份出处，只选到一侧时提示未覆盖', () => {
  const { targetIds } = prepareSearch('对比《员工手册》和《新版员工手册》的年假', documents)
  const a = hit(0, { text: '年假五天' })
  const b = hit(1, { text: '年假五天', score: 0.6 })
  const all = buildSearchReport(rankPassages([a, b], { targetIds }), documents, targetIds, 100)
  assert.deepEqual(
    all.selected.map((item) => item.documentId),
    ['d0', 'd1']
  )
  assert.equal(all.allChunksSelected, true)
  assert.equal(all.notice, undefined)
  const partial = buildSearchReport(rankPassages([a], { targetIds }), documents, targetIds, 75)
  assert.equal(partial.allChunksSelected, false)
  assert.match(partial.notice, /部分比较资料/)
  assert.equal(partial.report.elapsedMs, 75)
  assert.equal(partial.preview[0].text, '年假五天')
  assert.equal('text' in partial.report.items[0], false)
  const limited = buildSearchReport(rankPassages([a, b], { targetIds, budget: 0 }), documents, targetIds, 75)
  assert.equal(limited.reason, 'context_budget')
  assert.equal(limited.notice, undefined)
})

test('两份文档中只有一份可查时，即使选中它的全文也不算覆盖两份', () => {
  const { targetIds } = prepareSearch('对比《员工手册》和《福利政策》', documents)
  assert.deepEqual(targetIds, ['d0'])
  const result = buildSearchReport(rankPassages([hit(0)], { targetIds }), documents, targetIds, 60)
  assert.equal(result.allChunksSelected, false)
  assert.match(result.notice, /部分比较资料/)
})

test('向量和关键词分别除以本路最高分，再按 70/30 合并，改变分值单位不改变结果', () => {
  for (const scale of [0.001, 100]) {
    const rows = [
      hit(0, { score: 0.9, keywordRank: 3, keywordScore: 0.1 * scale }),
      hit(1, { score: 0.6, keywordRank: 1, keywordScore: scale }),
      hit(2, { score: 0.59, keywordRank: 2, keywordScore: 0.3 * scale })
    ]
    // c1 的 0.767 超过 c0 的 0.73。只提高 c0 的关键词分后，c0 以 0.784 反超。
    assert.equal(rankPassages(rows).selected[0].chunkId, 'c1')
    rows[0].keywordScore = 0.28 * scale
    assert.equal(rankPassages(rows).selected[0].chunkId, 'c0')
  }
})

test('只计算各路前 20 的正分，单路命中和全零分不会稀释另一条路径', () => {
  const rows = [
    hit(0, { score: 0.99, keywordRank: 21, keywordScore: 99 }),
    hit(1, { score: 0.56, keywordRank: 1, keywordScore: 0.5 }),
    hit(2, { score: 0.1, vectorRank: undefined, keywordRank: 2, keywordScore: 0.2 })
  ]
  // c0 只有向量分 0.7。c1 两路相加约 0.696，排在 c0 之后。
  assert.deepEqual(
    rankPassages(rows).selected.map((s) => s.chunkId),
    ['c0', 'c1', 'c2']
  )
  const keywords = [
    hit(3, { score: 0, vectorRank: undefined, keywordRank: 2, keywordScore: 0.3 }),
    hit(4, { score: 0, vectorRank: undefined, keywordRank: 1, keywordScore: 0.9 })
  ]
  assert.deepEqual(
    rankPassages(keywords).selected.map((s) => s.chunkId),
    ['c4', 'c3']
  )
  assert.deepEqual(rankPassages([hit(0, { score: 0, keywordRank: 1 })]).selected, [])
})

test('两路按片段合并，MMR 优先选择互补内容，保留原始分数、定位、过滤原因和最终编号', () => {
  const rows = [
    hit(0, { vectorRank: 1, score: 0.99 }),
    hit(1, { vectorRank: 5, keywordScore: 0.3, page: 7 }),
    hit(1, { vectorRank: undefined, keywordRank: 3, keywordScore: 0.8, page: 7 }),
    hit(2, { vectorRank: 3, vector: [0, 1], paragraph: 9 }),
    hit(3, { vectorRank: 4, vector: [0, 1], text: '资料正文2' }),
    hit(4, { vectorRank: 6, documentId: 'd1' }),
    hit(5, { vectorRank: 21 })
  ]
  const result = rankPassages(rows)
  assert.deepEqual(
    result.selected.map((item) => [item.ref, item.chunkId]),
    [
      ['K1', 'c1'],
      ['K2', 'c2'],
      ['K3', 'c0']
    ]
  )
  assert.equal(result.selected[0].page, 7)
  assert.equal(result.selected[1].paragraph, 9)
  assert.equal(result.items.length, 5)
  assert.equal(result.items[0].keywordScore, 0.8)
  assert.equal(result.items[0].score, 0.8)
  assert.equal(result.items.filter((i) => i.reason.includes('重复')).length, 2)
  assert.ok(result.estimatedTokens > 0)
  const clipped = rankPassages(rows, { budget: 1 })
  assert.equal(clipped.selected.length, 0)
  assert.equal(clipped.estimatedTokens, 0)
  assert.ok(clipped.items.every((i) => i.reason.includes('预算')))
  const limited = rankPassages(Array.from({ length: 9 }, (_, i) => hit(i)))
  assert.equal(limited.selected.length, 5)
  assert.equal(limited.items.filter((i) => i.reason.includes('上限')).length, 4)
})

test('按实际向量排名只取前 20 段，合并重复 ID 后最多选 5 段且遵守预算', () => {
  const hits = Array.from({ length: 25 }, (_, i) => hit(i, { score: i / 25, vectorRank: 25 - i }))
  const rows = [...hits, hits.at(-1)]
  const { selected, items } = rankPassages(rows)
  assert.deepEqual(
    selected.map((item) => item.chunkId),
    ['c24', 'c23', 'c22', 'c21', 'c20']
  )
  assert.equal(items.length, 20)
  assert.equal(items.at(-1).chunkId, 'c5')
  assert.equal(rankPassages(rows, { budget: 1 }).selected.length, 0)
  const repeated = rankPassages([...Array(20).fill(hits.at(-1)), hits[18]])
  assert.deepEqual(
    repeated.selected.map((item) => item.chunkId),
    ['c24', 'c18']
  )
})

test('已有可检索版本优先，其次是处理中、暂停、失败与空库', async () => {
  const { documentStatus } = await import('@/app/api/knowledge/search/query')
  const paused = { id: 'a', versionId: null, pending: true, paused: true }
  const active = { ...paused, versionId: 'active' }
  const indexing = { ...paused, id: 'b', paused: false }
  const failed = { ...indexing, pending: false }
  assert.equal(documentStatus([active, indexing]), 'ready')
  assert.equal(documentStatus([paused, indexing]), 'indexing')
  assert.equal(documentStatus([paused, failed]), 'paused')
  assert.equal(documentStatus([failed]), 'failed')
  assert.equal(documentStatus([{ ...failed, id: null }]), 'empty')
})
