import assert from 'node:assert/strict'
import { test } from 'node:test'
import { webFetch, webSearch } from '../app/api/chat/tools/keenable.ts'
import { ordinaryTools } from '../app/api/chat/tools/tool-manager.ts'

test('普通聊天按联网开关注册工具，工具说明与实际清单一致', () => {
  for (const enabled of [undefined, false, true]) {
    const { tools, toolsDescription } = ordinaryTools(enabled)
    const names = Object.keys(tools)
    assert.ok(names.includes('github_get_commit'))
    assert.deepEqual(
      names.filter((name) => name.startsWith('web_')),
      enabled ? ['web_search', 'web_fetch'] : []
    )
    assert.deepEqual(toolsDescription.match(/(?:github|web)_\w+/g), names)
  }
})

const url = 'https://example.org/article'

function mockKeenable(t, response) {
  const original = process.env.KEENABLE_API_KEY
  process.env.KEENABLE_API_KEY = 'test-key'
  t.after(() => {
    if (original === undefined) delete process.env.KEENABLE_API_KEY
    else process.env.KEENABLE_API_KEY = original
  })
  return t.mock.method(globalThis, 'fetch', async () => response)
}

test('搜索使用服务端密钥，保留来源和摘要，排除账户信息', async (t) => {
  const results = [{ url, title: 'Example', snippet: '内容', published_at: '2026-01-01T00:00:00Z' }]
  const request = mockKeenable(t, Response.json({ results, usage: { credits_remaining: 123 } }))
  const { signal } = new AbortController()
  const output = await webSearch.execute({ query: '测试' }, { abortSignal: signal })
  assert.deepEqual(output, { results })
  const [endpoint, options] = request.mock.calls[0].arguments
  assert.equal(endpoint, 'https://api.keenable.ai/v1/search')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers['X-API-Key'], 'test-key')
  assert.equal(options.signal, signal)
  assert.deepEqual(JSON.parse(options.body), { query: '测试', max_results: 6, snippet_max_length: 1000 })
})

test('网页抓取去重，部分失败时仍返回成功页面和失败原因', async (t) => {
  const missing = 'https://example.org/missing'
  const results = [
    { url, status: 'ok', content: '正文', truncated: false },
    { url: missing, status: 'no_content', error: { code: 'not_found', message: 'Not found' } }
  ]
  const request = mockKeenable(t, Response.json({ status: 'partial', results }))
  const output = await webFetch.execute({ urls: [url, missing, url] }, {})
  assert.deepEqual(output, { status: 'partial', results })
  const [endpoint, options] = request.mock.calls[0].arguments
  assert.equal(endpoint, 'https://api.keenable.ai/v1/fetch')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers['X-API-Key'], 'test-key')
  assert.deepEqual(JSON.parse(options.body), { urls: [url, missing], content: { max_chars: 8000 } })
})

test('拒绝空查询、非网页地址和超过 20 个网址的请求', () => {
  assert.equal(webSearch.inputSchema.safeParse({ query: '  ' }).success, false)
  for (const urls of [[], ['file:///etc/example'], Array(21).fill(url)]) {
    assert.equal(webFetch.inputSchema.safeParse({ urls }).success, false)
  }
})

test('未配置密钥时不发请求，接口错误不透传响应正文', async (t) => {
  const request = mockKeenable(t, new Response('private response', { status: 429 }))
  await assert.rejects(webFetch.execute({ urls: [url] }, {}), { message: 'Keenable fetch 请求失败 (HTTP 429)' })
  process.env.KEENABLE_API_KEY = ' '
  await assert.rejects(webSearch.execute({ query: '测试' }, {}), /KEENABLE_API_KEY/)
  assert.equal(request.mock.callCount(), 1)
})
