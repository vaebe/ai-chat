import './paths.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { convertToModelMessages } from 'ai'

const { completedTurns } = await import('@/app/api/chat/conversations/rules')

function dialogue(id, baseId = null, scopeRevision = 0, versionIds = []) {
  const metadata = { turnId: id, turnStatus: 'completed', scopeRevision, baseId }
  return [
    {
      role: 'user',
      id,
      metadata: JSON.stringify(metadata),
      parts: JSON.stringify([{ type: 'text', text: '问题' + id }])
    },
    {
      role: 'assistant',
      id: 'answer-' + id,
      metadata: JSON.stringify({ ...metadata, answerStatus: 'answered', documentVersionIds: versionIds }),
      parts: JSON.stringify([{ type: 'text', text: '回答' + id }])
    }
  ]
}

test('按明确的轮次配对，首次选库、换库、取消后都保留已完成的普通问答，跳过失败、截断和缺失轮次', () => {
  const [first, firstReply] = dialogue('1')
  const [next, nextReply] = dialogue('2', 'A', 1)
  const [partial, partialReply] = dialogue('partial')
  const [stopped, stoppedReply] = dialogue('stopped')
  const [only, noId] = dialogue('only')
  const pairs = completedTurns([
    first,
    next,
    nextReply,
    firstReply,
    { ...stopped, metadata: stopped.metadata.replace('completed', 'cancelled') },
    stoppedReply,
    partial,
    { ...partialReply, metadata: partialReply.metadata.replace('answered', 'partial') },
    only,
    { ...noId, metadata: '{"turnStatus":"completed","answerStatus":"answered"}' },
    ...dialogue('3', 'B', 2),
    ...dialogue('4', null, 3)
  ])
  assert.deepEqual(
    pairs.map(({ user, assistant }) => [user.id, assistant.id]),
    [
      ['2', 'answer-2'],
      ['1', 'answer-1'],
      ['3', 'answer-3'],
      ['4', 'answer-4']
    ]
  )
})

test('模型可读到旧附件、最终正文与签名，不能读到旧查库调用、返回原文、来源编号、报告或展示摘要', async () => {
  const [user, reply] = dialogue('1', 'A', 1, ['v1'])
  user.parts = JSON.stringify([
    { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AA==' },
    { type: 'text', text: '合同怎么写？' }
  ])
  const knowledge = {
    type: 'tool-search_knowledge',
    toolCallId: 'old',
    state: 'output-available',
    input: { query: '旧查询' },
    output: { passages: ['私有原文'] }
  }
  const parts = [
    { type: 'data-thinking-summary', data: '展示摘要' },
    { type: 'step-start' },
    { type: 'text', text: '中间计划' },
    knowledge,
    { ...knowledge, type: 'dynamic-tool', toolName: 'search_knowledge', toolCallId: 'dynamic' },
    { type: 'step-start' },
    { type: 'text', text: '试用期三个月〔1', providerMetadata: { google: { thoughtSignature: '签名' } } },
    { type: 'text', text: '〕〔网7〕。代码 `〔1〕`' }
  ]
  reply.parts = JSON.stringify(parts)
  reply.metadata = JSON.stringify({
    ...JSON.parse(reply.metadata),
    citations: [{ ref: 'K3', order: 1, documentId: 'd', versionId: 'v1', chunkId: 'c' }],
    webSources: [{ order: 7, url: 'https://example.org', title: '网页' }],
    retrieval: { items: ['报告'] }
  })
  const [pair] = completedTurns([user, reply])
  const model = await convertToModelMessages([pair.user, pair.assistant])
  assert.deepEqual(
    model.map((m) => m.role),
    ['user', 'assistant']
  )
  assert.equal(model[0].content[0].type, 'file')
  assert.equal(model[0].content[1].text, '合同怎么写？')
  assert.equal(model[1].content[0].providerOptions.google.thoughtSignature, '签名')
  assert.equal(model[1].content.map((p) => p.text).join(''), '试用期三个月。代码 `〔1〕`')
  assert.doesNotMatch(JSON.stringify(model), /展示摘要|报告|旧查询|私有原文|中间计划|search_knowledge/)
  assert.deepEqual(JSON.parse(reply.parts), parts)
})

test('前文按原库逐条核对，换版、删除、归属不符或未引用的入选版本失效时，只移除相关问答', async () => {
  const { versionsMatch } = await import('@/app/api/knowledge/versions')
  const pairs = completedTurns([
    ...dialogue('1', null, 0),
    ...dialogue('2', 'A', 1, ['v1']),
    ...dialogue('3', 'A', 1, ['v1', 'old']),
    ...dialogue('4', 'B', 2, ['v1']),
    ...dialogue('5', 'B', 2, ['v2']),
    ...dialogue('6', 'B', 2, ['deleted']),
    ...dialogue('7', null, 3, ['v1']),
    ...dialogue('8', 'A', 4)
  ])
  const owners = new Map([
    ['v1', 'A'],
    ['v2', 'B'],
    ['new', 'A']
  ])
  const eligible = pairs.filter((pair) => versionsMatch(pair.meta, owners))
  assert.deepEqual(
    eligible.map((pair) => pair.user.id),
    ['1', '2', '5', '8']
  )
})

test('早期摘要只包含用户的问题与已核实标题，排除回答、候选文本和无效引用', async () => {
  const { topicSummary } = await import('@/app/api/chat/conversations/rules')
  const [user, reply] = dialogue('1', 'A', 1, ['v1', 'v2'])
  reply.metadata = JSON.stringify({
    ...JSON.parse(reply.metadata),
    citations: [
      { chunkId: 'c1', versionId: 'v1' },
      { chunkId: 'c2', versionId: 'v2', name: '不可用标题' }
    ],
    retrieval: { items: [{ name: '候选文档', text: '原文' }] }
  })
  const pairs = completedTurns([user, reply, ...dialogue('2')])
  const labels = new Map([[pairs[0].meta.citations[0], '劳动手册.pdf']])
  assert.equal(topicSummary(pairs, labels), '问题1 · 劳动手册.pdf\n问题2')
})

test('监控和保存同时核对原库依赖与本轮新检索，不把前文版本追加到本轮记录', async () => {
  const { turnVersions } = await import('@/app/api/chat/turns')
  const earlier = { baseId: 'A', documentVersionIds: ['v1'] }
  const turn = { historyDependencies: [earlier], scope: { baseId: 'B' } }
  const current = ['v2']
  assert.deepEqual(turnVersions(turn, current), [earlier, { baseId: 'B', documentVersionIds: ['v2'] }])
  assert.deepEqual(current, ['v2'])
  assert.deepEqual(turnVersions({ ...turn, scope: { baseId: null } }, []), [earlier])
})

test('摘要空间不足时按完整话题裁剪，只跟踪实际进入模型的非空话题', async () => {
  const { summaryWithin } = await import('@/app/api/chat/context')
  const pairs = completedTurns([
    ...dialogue('1', 'A', 1, ['v1']),
    ...dialogue('2', 'A', 1, ['v2']),
    ...dialogue('3', 'B', 2, ['v3'])
  ])
  const summary = '旧'.repeat(90) + '\n\n最近的问题'
  assert.equal(summaryWithin(pairs, summary, 1), undefined)
  const kept = summaryWithin(pairs, summary, 80)
  assert.match(kept.message.content, /最近的问题/)
  assert.doesNotMatch(kept.message.content, /旧/)
  assert.deepEqual(
    kept.covered.map((pair) => pair.user.id),
    ['3']
  )
  assert.deepEqual(
    summaryWithin(pairs, summary, 800).covered.map((pair) => pair.user.id),
    ['1', '3']
  )
})

test('没有检索来源的普通回答保留原有序号和文字', () => {
  const [user, reply] = dialogue('1', 'A', 1)
  const text = '档号〔2026〕第3号，变量 [K1]'
  reply.parts = JSON.stringify([{ type: 'text', text }])
  assert.equal(completedTurns([user, reply])[0].assistant.parts[0].text, text)
})
