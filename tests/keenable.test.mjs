import assert from 'node:assert/strict'
import { test } from 'node:test'
import { webTools } from '../app/api/chat/tools/keenable.ts'
import { createTurnSources } from '../app/api/chat/tools/sources.ts'

test('拒绝空查询、非网页地址和超过 20 个网址的请求', () => {
  const { web_search, web_fetch } = webTools(createTurnSources())
  assert.equal(web_search.inputSchema.safeParse({ query: '  ' }).success, false)
  for (const urls of [[], ['file:///etc/example'], Array(21).fill('https://example.org/article')]) {
    assert.equal(web_fetch.inputSchema.safeParse({ urls }).success, false)
  }
})

test('搜索和读取同一网址复用编号，无法读取的网页不参与引用，工具结果只公开状态和数量', () => {
  const sources = createTurnSources()
  const { web_fetch } = webTools(sources)
  const urls = ['https://example.org/a', 'https://example.org/b']
  const search = sources.addWeb('q1', [{ url: urls[0], title: '首篇' }])
  sources.recordStep([
    {
      role: 'tool',
      content: [
        { type: 'tool-result', toolCallId: 'q1', output: sources.toModelOutput({ toolCallId: 'q1', output: search }) }
      ]
    }
  ])
  const output = sources.addWeb('q2', [
    { url: urls[0], content: '网页内容' },
    { url: 'https://example.org/error', error: { code: 'failed' } },
    { url: urls[1], title: '第二篇', content: '公开正文' }
  ])
  assert.deepEqual(output, { status: 'partial', count: 2 })
  const delivered = web_fetch.toModelOutput({ toolCallId: 'q2', output })
  sources.recordStep([{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 'q2', output: delivered }] }])
  const result = JSON.parse(delivered.value)
  assert.deepEqual(
    result.results.map((p) => p.ref),
    ['W1', undefined, 'W2']
  )
  assert.deepEqual(sources.web, [
    { url: urls[0], order: 1, title: '首篇' },
    { url: urls[1], order: 2, title: '第二篇' }
  ])
})

test('同一步先读网页再查资料时，后续检索只使用剩余空间', () => {
  const sources = createTurnSources()
  sources.remainingTokens = 1000
  sources.addWeb('read', [{ url: 'https://example.org/a', content: '甲'.repeat(500) }])
  assert.ok(sources.remainingTokens > 0 && sources.remainingTokens < 500)
  sources.addWeb('read-more', [{ url: 'https://example.org/b', content: '乙'.repeat(600) }])
  assert.equal(sources.remainingTokens, 0)
})
