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

test('拒绝空查询、非网页地址和超过 20 个网址的请求', () => {
  assert.equal(webSearch.inputSchema.safeParse({ query: '  ' }).success, false)
  for (const urls of [[], ['file:///etc/example'], Array(21).fill('https://example.org/article')]) {
    assert.equal(webFetch.inputSchema.safeParse({ urls }).success, false)
  }
})
