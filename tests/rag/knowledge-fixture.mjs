import './offline.mjs'
import { registerHooks } from 'node:module'
import assert from 'node:assert/strict'
import { state } from './route-services.mjs'

// 与路由测试共用离线网关和轮次记录。真实 SDK、历史筛选、预算和引用处理都在生成分支内运行。
const mocks = new Set([
  '@ai-sdk/gateway',
  '@/app/ai/server/turns',
  '@/app/ai/knowledge/server/usage',
  '@/app/ai/knowledge/search/query',
  './tools/keenable.ts'
])
const hooks = registerHooks({
  resolve(name, context, next) {
    if (
      (context.parentURL?.includes('/app/api/chat/') && mocks.has(name)) ||
      (context.parentURL?.endsWith('/ai/server/history.ts') && name === '@/lib/db')
    )
      return { shortCircuit: true, url: new URL('route-services.mjs', import.meta.url).href }
    return next(name, context)
  }
})
const { knowledgeChat } = await import('@/app/api/chat/knowledge')
hooks.deregister()

export async function runKnowledge(
  { turn, budget, model, publicQuery, history, question },
  parts,
  { search, searchWeb, source, signal = new AbortController().signal, deleted, summary }
) {
  const events = [],
    queries = [],
    privateCalls = [],
    prompts = []
  state.deleted = deleted
  state.search = (args) => {
    privateCalls.push(args)
    return search(args)
  }
  state.searchPublic = (query) => {
    queries.push(query)
    return searchWeb(query)
  }
  state.query = async (sql, args) => {
    if (sql.includes('FROM document_version')) return args[2].filter((id) => id !== 'deleted').map((id) => ({ id }))
    if (sql.includes('FROM document_chunk')) return [source]
    if (sql.includes('FROM conversation_summary')) return [{ content: summary }]
    assert.fail(sql)
  }
  state.calls = []
  state.deltas = parts
  const writer = { write: (chunk) => events.push(chunk) }
  let monitored
  const answer = await knowledgeChat(
    { writer, turn, budget, input: { model, publicQuery }, history, signal },
    question,
    (ids) => {
      monitored = ids
    }
  )
  assert.deepEqual(monitored, answer.dependencies)
  assert.equal(answer.finishReason, 'stop')
  assert.equal(state.calls.length, parts.length ? 1 : 0)
  for (const { prompt, tools } of state.calls) {
    assert.equal(tools?.length ?? 0, 0)
    const instructions = prompt.find((m) => m.role === 'system').content
    const data = JSON.parse(prompt.find((m) => m.role === 'user').content[0].text)
    for (const item of data.sources) assert.ok(!instructions.includes(item.text))
    prompts.push(data)
  }
  assert.ok(events.every((e) => e.type !== 'finish' && !e.messageMetadata?.citations))
  return { ...answer, events, queries, privateCalls, prompts }
}
