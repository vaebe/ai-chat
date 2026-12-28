import './offline.mjs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { expandQuestion, rankPassages, retrieve } = await import('@/app/ai/knowledge/search/retrieval')
const { indexProfile, tokenize } = await import('@/app/ai/knowledge/search/profile')
const { splitDocument } = await import('@/app/ai/knowledge/import/split')
const { knowledgePrompt } = await import('@/app/api/chat/prompts')
const { readCandidate, readCitation } = await import('@/app/ai/knowledge/server/citations')

const input = { userId: 'A', baseIds: ['manuals'], requestId: 'q', query: '那搜索一次返回几条？' }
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

test('比较带中文引号的概念时正常检索，引号内确为资料名称时仍分别查找', async () => {
  const documents = [
    { id: 'd0', name: '联网手册.md' },
    { id: 'd1', name: '旧版说明.md' },
    { id: 'd2', name: '搜.md' }
  ]
  const requests = []
  const services = {
    corpus: async () => ({ status: 'ready', documents }),
    embed: async () => [1, 0],
    candidates: async (request) => {
      requests.push(request)
      return [hit(0, { text: '搜索和抓取的区别' })]
    }
  }
  const result = await retrieve({ ...input, query: '比较“搜索”和“抓取”的区别' }, services)
  assert.equal(result.selected.length, 1)
  assert.equal(requests[0].documentId, undefined)
  for (const term of tokenize('搜索 抓取')) assert.ok(requests[0].terms.includes(term))
  await retrieve({ ...input, query: '比较“联网手册”和“旧版说明”' }, services)
  assert.deepEqual(
    requests.slice(1).map((r) => r.documentId),
    ['d0', 'd1']
  )
})

test('长表格只召回最后一段时，预览、回答、回看均带表头，位置仍指向原数据行', async () => {
  const header = '| 门店 | 销量 | 库存 |'
  const markdown = [
    header,
    '| --- | --- | --- |',
    ...Array.from({ length: 90 }, (_, i) => `| store-${i + 1} | 10 | 25 |`)
  ].join('\n')
  const chunks = splitDocument('表格.md', markdown)
  assert.equal(chunks[0].tableHeader, undefined)
  const last = chunks.at(-1)
  assert.equal(markdown.slice(last.startOffset, last.endOffset), last.text)
  assert.ok(!last.text.includes(header))
  const result = await retrieve(input, {
    corpus: async () => ({ status: 'ready', documents: [{ id: 'd0', name: '表格.md' }] }),
    embed: async () => [1, 0],
    candidates: async () => [hit(0, last)]
  })
  const expected = header + '\n' + last.text
  assert.match(expected, /store-90/)
  assert.equal(result.preview[0].text, expected)
  const prompt = knowledgePrompt('最后一家店的销量？', result.selected, [], {}, 6000)
  assert.equal(JSON.parse(prompt.prompt).sources[0].text, expected)
  const smaller = rankPassages([hit(0, { ...last, tableHeader: undefined })])
  assert.ok(result.report.estimatedTokens > smaller.estimatedTokens)
  const meta = {
    knowledgeMode: 'strict',
    turnStatus: 'completed',
    answerStatus: 'answered',
    citations: result.selected,
    retrieval: result.report
  }
  const read = async (sql) => {
    if (sql.includes('SELECT m.metadata')) return [{ metadata: JSON.stringify(meta) }]
    assert.match(sql, /c\."tableHeader"/)
    return [last]
  }
  assert.equal((await readCandidate('A', 'r', 'c0', read)).text, expected)
  assert.equal((await readCitation('A', 'r', 'K1', read)).text, expected)
  const wide = splitDocument('表格.md', markdown.replace('销量', '📈'.repeat(800)))
  assert.equal(Array.from(wide.at(-1).tableHeader).length, 600)
  assert.match(wide.at(-1).tableHeader, /已截短/)
})

test('保留中文和技术标识符，追问向量包含上轮问题和来源，本轮关键词不因次数或文件扩展名误召回', async () => {
  const terms = tokenize('搜索 Ｅ-２０４，api.search、v1.2.3')
  for (const term of ['搜索', 'e-204', 'api.search', 'v1.2.3']) assert.ok(terms.includes(term))
  assert.equal(expandQuestion('公司年假有几天？', previous), '公司年假有几天？')
  const docs = [
    hit(0, { name: '联网手册.md', text: '每次搜索最多返回 6 条公开网页的标题、链接和摘要。' }),
    hit(2, { name: '旧版说明.md', text: '旧版每次只能导出 10 份报告。' }),
    hit(6, { name: '备份说明.txt', text: '系统每天凌晨只保留一次增量备份。' })
  ]
  const result = await retrieve(
    { ...input, previous },
    {
      corpus: async () => ({ status: 'ready', documents: docs }),
      embed: async (userId, text, requestId) => {
        assert.deepEqual(
          [userId, text, requestId],
          ['A', [previous.text, ...previous.titles, input.query].join('\n'), 'q']
        )
        return [1, 0]
      },
      candidates: async ({ terms }) => {
        assert.deepEqual(terms, ['搜索', '返回'])
        return docs.map((doc) => {
          const words = tokenize(doc.name + ' ' + doc.text)
          const keywordScore = terms.filter((t) => words.includes(t)).length
          return { ...doc, score: 0.4, keywordScore, keywordRank: keywordScore ? 1 : undefined }
        })
      }
    }
  )
  assert.deepEqual(
    result.selected.map((s) => s.documentId),
    ['d0']
  )
  assert.match(result.selected[0].text, /6 条/)
  assert.equal(result.preview.length, 3)
  assert.equal(result.report.items.filter((item) => !item.selected && item.reason.includes('相关度')).length, 2)
  assert.doesNotMatch(JSON.stringify(result.report), /备份频率|增量备份|vector|正文/)
  assert.doesNotMatch(JSON.stringify(result.selected), /score|vector|keywordRank/)
})

test('明确错误码只查完整标识符。缺失前文或单数指代多个来源时先澄清，不调用向量模型', async () => {
  let calls = 0
  const services = {
    corpus: async () => ({ status: 'ready', documents: [] }),
    embed: async () => {
      calls++
      return [1, 0]
    },
    candidates: async ({ terms }) => {
      assert.ok(terms.includes('e-204') && !terms.includes('204') && !terms.includes('e'))
      return []
    }
  }
  for (const question of [
    { query: '那失败的呢？' },
    { query: '它怎么处理？', previous: { text: '如何导入？', titles: ['手册.md', '指南.md'] } }
  ]) {
    const result = await retrieve({ ...input, ...question }, services)
    assert.match(result.clarification, /说明/)
    assert.deepEqual(result.selected, [])
    assert.equal(result.report.estimatedTokens, 0)
  }
  assert.equal(calls, 0)
  await retrieve({ ...input, query: '遇到 E-204 怎么办？' }, services)
  assert.equal(calls, 1)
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

test('分别查询指定文档，复用一次问题向量，缺资料或某一侧无关时标明缺口，同名歧义不猜测', async () => {
  const docs = [
    { id: 'd0', name: '旧版说明.md', versionId: 'v0', totalChunks: 1 },
    { id: 'd1', name: '新版说明.pdf', versionId: 'v1', totalChunks: 1 },
    { id: 'd2', name: '其他资料.md', versionId: 'v2', totalChunks: 20 }
  ]
  const question = { ...input, query: '比较《旧版说明》和《新版说明》的导出限制。' }
  const requested = []
  let calls = 0
  let onTopic = true
  const services = {
    corpus: async () => ({ status: 'ready', documents: docs }),
    embed: async () => {
      calls++
      return [1, 0]
    },
    candidates: async ({ userId, baseIds, documentId, vector, terms }) => {
      assert.deepEqual([userId, baseIds, vector], ['A', ['manuals'], [1, 0]])
      assert.ok(terms.includes('导出') && !terms.includes('说明'))
      requested.push(documentId)
      return documentId === 'd0'
        ? [hit(0, { text: '相同条款' })]
        : [hit(1, { text: '相同条款', score: onTopic ? 0.9 : 0.2 })]
    }
  }
  const all = await retrieve(question, services)
  assert.equal(calls, 1)
  assert.deepEqual(requested, ['d0', 'd1'])
  // 两份文档都需覆盖，片段按实际相似度 0.9、0.8 排列。
  assert.deepEqual(
    all.selected.map((s) => s.documentId),
    ['d1', 'd0']
  )
  assert.equal(all.notice, undefined)
  assert.equal(all.allChunksSelected, true)
  onTopic = false
  const missing = await retrieve(question, services)
  assert.deepEqual(
    missing.selected.map((s) => s.documentId),
    ['d0']
  )
  assert.match(missing.notice, /部分比较资料/)
  assert.equal(missing.allChunksSelected, false)
  docs.splice(1, 1)
  requested.length = 0
  const absent = await retrieve(question, services)
  assert.deepEqual(requested, ['d0'])
  assert.match(absent.notice, /部分比较资料/)
  docs.push({ id: 'd3', name: '旧版说明.md' })
  const ambiguous = await retrieve(question, services)
  assert.match(ambiguous.clarification, /同名/)
  assert.equal(calls, 3)
  docs.splice(0, docs.length, { id: 'd0', name: '手册.md' }, { id: 'd1', name: '手册.pdf' })
  requested.length = 0
  await retrieve({ ...input, query: '比较手册.md 和手册.pdf 的导出限制' }, services)
  assert.deepEqual(requested, ['d1', 'd0'])
})

// 仅在本测试文件替换身份、SQL 执行与向量生成。保留真实 Action、参数验证、选库鉴权和查询组装。
const fakeUrl =
  'data:text/javascript,' +
  encodeURIComponent(`
  export const state = {userId:'A'}
  export const auth=async()=>{
    if (state.authError) throw state.authError
    return {userId:state.userId}
  }
  export const sql=(...args)=>state.sql(...args)
  export const embedQuery=(...args)=>state.embed(...args)
`)
const { state } = await import(fakeUrl)
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@clerk/nextjs/server') return { shortCircuit: true, url: fakeUrl }
    if (
      context.parentURL?.endsWith('/app/ai/knowledge/search/query.ts') &&
      ['@/lib/db', './embedding.ts'].includes(name)
    )
      return { shortCircuit: true, url: fakeUrl }
    return next(name, context)
  }
})
const { testRetrieval } = await import('@/app/ai/knowledge/actions')
const { searchKnowledge } = await import('@/app/ai/knowledge/search/query')
hooks.deregister()

test('检索测试遇到登录服务异常时返回检索失败提示，不向页面抛出内部错误', async (t) => {
  state.authError = new Error('auth unavailable')
  t.after(() => {
    delete state.authError
  })
  assert.deepEqual(await testRetrieval({ query: '测试', baseIds: ['manuals'] }), {
    code: 503,
    msg: '资料检索失败，请稍后重试'
  })
})

test('检索测试 Action 校验身份、库范围和长度，返回原文前复查全部候选，不向客户端返回向量', async () => {
  const request = { query: '连接错误 E-204 怎么办？', baseIds: ['manuals'] }
  let calls = 0
  let removed = false
  const statements = []
  state.embed = async (id, query) => {
    calls++
    assert.deepEqual([id, query], ['A', request.query])
    return [1, 0]
  }
  state.sql = async (sql, args) => {
    statements.push(sql)
    if (sql.includes('FOR SHARE')) return args[0] === 'A' ? [{ id: 'manuals' }] : []
    assert.deepEqual(args.slice(0, 3), ['A', ['manuals'], indexProfile])
    if (sql.includes('SELECT d.id,d.name')) {
      assert.match(sql, /v\.id AS "versionId",v\."totalChunks"/)
      return [{ id: 'd1', name: '手册.md', ready: true, versionId: 'v1', totalChunks: 1 }]
    }
    if (sql.includes('WITH semantic')) {
      assert.match(sql, /c\."tableHeader"/)
      assert.match(sql, /ts_rank_cd/)
      assert.match(sql, /c\.keywords @@/)
      assert.equal(sql.match(/b\."userId"=\$1/g).length, 2)
      assert.match(sql, /d\."activeVersionId"=v\.id/)
      assert.equal(sql.match(/LIMIT 20/g).length, 2)
      assert.ok(args[4].includes('"e-204"'))
      return [
        { ...hit(1), embedding: '[1,0]', keywordRank: 1, keywordScore: 0.8 },
        { ...hit(2), embedding: '[1,0]', keywordRank: null, score: 0.1 }
      ]
    }
    assert.match(sql, /c\.id=ANY/)
    assert.deepEqual(args[3], ['c1', 'c2'])
    return removed ? [{ id: 'c1' }] : [{ id: 'c1' }, { id: 'c2' }]
  }
  state.userId = null
  assert.equal((await testRetrieval(request)).code, 401)
  state.userId = 'A'
  for (const extra of [
    { baseIds: [] },
    { baseIds: ['a', 'a'] },
    { baseIds: ['a', 'b', 'c', 'd'] },
    { query: ' ' },
    { query: 'x'.repeat(1801) },
    { previous },
    { budget: 1 },
    { userId: 'B' }
  ]) {
    assert.deepEqual(await testRetrieval({ ...request, ...extra }), { code: 400, msg: '请检查知识库范围和问题长度' })
  }
  assert.deepEqual(statements, [])
  state.userId = 'B'
  assert.equal((await testRetrieval(request)).code, 404)
  state.userId = 'A'
  assert.equal((await testRetrieval({ ...request, baseIds: ['manuals', 'foreign'] })).code, 404)
  assert.equal(calls, 0)
  const allowed = await testRetrieval(request)
  assert.equal(allowed.code, 0)
  assert.equal(allowed.msg, '检索完成')
  assert.equal(allowed.data.items[0].reason, '预计选用')
  assert.equal(allowed.data.items[0].text, '资料正文1')
  assert.doesNotMatch(JSON.stringify(allowed.data), /embedding|vector/)
  const selection = ({ items }) => items.map(({ chunkId, selected, ref }) => [chunkId, selected, ref])
  assert.deepEqual(selection(allowed.data), [
    ['c1', true, 'K1'],
    ['c2', false, undefined]
  ])
  // 未入选的片段在召回后失效，正式检索无需复查它，检索测试须阻止原文返回。
  removed = true
  const complete = { ...input, ...request, budget: 12000 }
  const chat = await searchKnowledge(complete)
  assert.deepEqual(selection(chat.report), selection(allowed.data))
  const limited = await searchKnowledge({ ...complete, budget: 1 })
  assert.deepEqual(limited.selected, [])
  assert.match(limited.report.items[0].reason, /预算/)

  const lost = await testRetrieval(request)
  assert.equal(lost.code, 404)
  assert.equal(lost.data, undefined)
  assert.equal(calls, 4)
})

test('指定扩展名的比较不以其他格式替代，省略扩展名时仍可匹配', async () => {
  const documents = [
    { id: 'd0', name: '手册.md' },
    { id: 'd1', name: '说明.pdf' }
  ]
  for (const query of [
    '比较《手册.pdf》和《说明.pdf》',
    '比较“手册.pdf”和“说明.pdf”',
    '比较手册.pdf和说明.pdf',
    '比较《手册》和《说明.pdf》'
  ]) {
    const ids = []
    const result = await retrieve(
      { ...input, query },
      {
        corpus: async () => ({ status: 'ready', documents }),
        embed: async () => [1, 0],
        candidates: async ({ documentId }) => {
          ids.push(documentId)
          return [hit(documentId === 'd0' ? 0 : 1)]
        }
      }
    )
    if (query.includes('手册.pdf')) {
      assert.deepEqual(ids, ['d1'])
      assert.match(result.notice, /部分比较资料/)
    } else assert.deepEqual(ids, ['d0', 'd1'])
  }
})
