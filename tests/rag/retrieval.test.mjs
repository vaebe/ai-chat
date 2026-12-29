import './paths.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { expandQuestion, rankPassages, selectEvidence } = await import('@/app/ai/knowledge/search/retrieval')
const { tokenize } = await import('@/app/ai/knowledge/search/profile')
const previous = { text: '联网工具可以读取几个网页？', titles: ['联网手册.md'] }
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

test('中文和技术标识符分词，独立问题无需补全', () => {
  const terms = tokenize('搜索 Ｅ-２０４，api.search、v1.2.3')
  for (const term of ['搜索', 'e-204', 'api.search', 'v1.2.3']) assert.ok(terms.includes(term))
  assert.equal(expandQuestion('公司年假有几天？', previous), '公司年假有几天？')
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

test('按相似度先取 20 段，过滤、去重后最多 5 段，保留上下文空间', () => {
  const source = { documentId: 'd', versionId: 'v', name: '手册.md', headingPath: '网页', chunkId: 'c', text: '正文' }
  const hits = Array.from({ length: 25 }, (_, i) => ({ ...source, text: String(i), chunkId: String(i), score: i / 25 }))
  const selected = selectEvidence([...hits, hits.at(-1)])
  assert.deepEqual(
    selected.map((h) => h.chunkId),
    ['24', '23', '22', '21', '20']
  )
  assert.equal(selectEvidence(hits, 1).length, 0)
  assert.equal(selectEvidence([...Array(20).fill(hits.at(-1)), hits[18]]).length, 1)
})
