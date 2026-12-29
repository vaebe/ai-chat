import './offline.mjs'
import { hash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readUIMessageStream } from 'ai'
import { createGateway } from '@ai-sdk/gateway'
import { readSample, pdfSample, scanDrawing } from './file-samples.mjs'
import { getDocument, useNodePdf } from './pdfjs-node.mjs'
import { state, uploads } from './route-services.mjs'

const { getChatAttachments } = await import('@/lib/object-storage')
const { documentStorage } = await import('@/app/ai/knowledge/server/storage')
const { makePlan } = await import('@/app/ai/knowledge/import/split')
const { pluginFor } = await import('@/app/ai/knowledge/import/formats')
const { getFileHash } = await import('@/lib/browser-upload')
const { emptyScope } = await import('@/app/ai/knowledge/server/scope')

const { createChatTransport } = await import('@/app/ai/[id]/transport')
const { importFile } = await import('@/app/ai/knowledge/import/import-file')

// Node 直接加载 Next 路由。只在本测试进程把登录、持久化、检索和网关指向内存服务。
const mocks = new Set([
  '@clerk/nextjs/server',
  '@ai-sdk/gateway',
  '@/app/ai/server/model-catalog',
  '@/lib/prisma',
  '@/app/ai/server/turns',
  '@/app/ai/knowledge/server/usage',
  '@/app/ai/knowledge/search/query'
])
const hooks = registerHooks({
  resolve(name, context, next) {
    const fromChat = /\/app\/(?:api\/chat|ai\/server)\//.test(context.parentURL)
    if (
      (fromChat && mocks.has(name)) ||
      (context.parentURL?.endsWith('/ai/actions.ts') && ['@clerk/nextjs/server', '@/lib/db'].includes(name)) ||
      (/\/ai\/server\/(attachments|conversations)\.ts$/.test(context.parentURL) && name === '@/lib/db') ||
      (context.parentURL?.endsWith('/knowledge/server/response.ts') && name === '@clerk/nextjs/server') ||
      name === '@/app/ai/knowledge/import/server/imports'
    )
      return { shortCircuit: true, url: new URL('route-services.mjs', import.meta.url).href }
    return next(name, context)
  }
})
const { chatObjectKey, modelMessage } = await import('@/app/ai/server/attachments')
const { POST } = await import('@/app/api/chat/route')
const { getAiMessages } = await import('@/app/ai/actions')
const { POST: authorizeChat, GET: previewChat } = await import('@/app/api/chat/attachments/route')
const { POST: authorize } = await import('@/app/api/knowledge/uploads/route')
const { POST: recognize } = await import('@/app/api/knowledge/uploads/[id]/recognize/route')
const { POST: complete } = await import('@/app/api/knowledge/uploads/[id]/complete/route')
const { POST: processBatch } = await import('@/app/api/knowledge/versions/[id]/process/route')
const { imports } = await import('@/app/ai/knowledge/import/server/imports')
hooks.deregister()

function send(id, scopeRevision = 0, publicQuery, parts = [{ type: 'text', text: '测试问题' }], model = 'offline') {
  const body = {
    id: 'chat',
    message: { id, role: 'user', parts },
    model,
    userTools: { enableWebSearch: true },
    date: '2026-12-27 20:00:00',
    timestamp: 1000,
    publicQuery,
    scopeRevision
  }
  return POST(new Request('https://offline.invalid/api/chat', { method: 'POST', body: JSON.stringify(body) }))
}

test('聊天路由和 AI SDK 真实流协议，普通聊天保留原工具，选库后无工具，重送只调用一次', async (t) => {
  const key = process.env.KEENABLE_API_KEY
  process.env.KEENABLE_API_KEY = 'offline'
  t.after(() => {
    if (key === undefined) delete process.env.KEENABLE_API_KEY
    else process.env.KEENABLE_API_KEY = key
  })
  const search = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ results: [{ url: 'https://public.invalid/item', title: '测试公开标题', snippet: '测试摘要' }] })
  )

  state.user = null
  assert.equal((await send('none')).status, 401)
  state.user = 'B'
  assert.equal((await send('not-owned')).status, 404)
  state.user = 'A'
  state.authCalls = 0
  const plain = await send('ordinary')
  assert.equal(plain.status, 200)
  assert.equal(state.authCalls, 1)
  const stream = await plain.text()
  assert.doesNotMatch(stream, /"type":"error"/)
  assert.match(stream, /模拟回复/)
  assert.ok(state.calls[0].tools.some((t) => t.name === 'web_search'))
  assert.ok(state.calls[0].tools.some((t) => t.name.startsWith('github_')))
  const instructions = state.calls[0].prompt.find((message) => message.role === 'system').content
  assert.match(instructions, /当前日期: 2026-12-27 20:00:00  \n- 当前时间戳: 1000  \n/)
  assert.match(instructions, /1\. \*\*输出格式\*\*  \n   - 严格使用 Markdown 格式。  \n/)
  assert.equal(state.saved[0].message.parts.at(-1).text, '模拟回复。')
  assert.equal(state.searches, 0)
  state.scope = { ...emptyScope(), knowledgeMode: 'strict', scopeRevision: 1, baseIds: ['kb'] }
  assert.equal((await send('stale')).status, 409)
  const scoped = await send('strict', 1)
  assert.equal(scoped.status, 200)
  const strict = await scoped.text()
  assert.doesNotMatch(strict, /"type":"error"|私有示例原文/)
  assert.match(strict, /〔1〕/)
  const events = strict
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice(6)))
  assert.equal(events.at(-1).type, 'finish')
  assert.ok(events.slice(0, -1).every((e) => e.type !== 'finish' && !e.messageMetadata?.citations))
  const ui = ReadableStream.from(events)
  const messages = await Array.fromAsync(readUIMessageStream({ stream: ui, terminateOnError: true }))
  const final = messages.at(-1)
  assert.equal(final.id, state.saved[1].message.id)
  assert.equal(final.parts.at(-1).text, state.saved[1].message.parts[0].text)
  assert.equal(final.metadata.answerStatus, 'answered')
  assert.equal(final.metadata.citations[0].name, '手册')
  assert.equal(state.calls[1].tools?.length ?? 0, 0)
  assert.match(JSON.stringify(state.calls[1].prompt), /私有示例原文/)
  assert.equal(state.saved[1].metadata.citations[0].chunkId, 'c1')
  assert.equal((await send('strict', 1)).status, 409)
  assert.equal(state.calls.length, 2)
  assert.equal(state.searches, 1)
  assert.equal(state.reservations.length, 1)
  assert.equal(state.actual.tokens, 21)
  assert.equal(state.saved[1].metadata.usageDetails.inputTokens, 18)
  assert.equal(state.saved[1].metadata.usageDetails.outputTokens, 3)
  assert.equal((await send('bad', 1, '越界搜索')).status, 400)
  assert.equal(search.mock.callCount(), 0)
  state.scope = { ...state.scope, knowledgeMode: 'mixed', scopeRevision: 2 }
  const mixed = await send('mixed', 2, ' 公开关键词 ')
  assert.equal(mixed.status, 200)
  assert.match(await mixed.text(), /〔1〕〔网1〕/)
  assert.equal(state.calls[2].tools?.length ?? 0, 0)
  assert.equal(state.saved[2].metadata.webSources[0].title, '测试公开标题')
  assert.equal(state.saved[2].metadata.usageDetails.inputTokens, 18)
  const skipped = await send('skip', 2)
  assert.equal(skipped.status, 200)
  assert.doesNotMatch(await skipped.text(), /网1|测试公开标题|"type":"error"/)
  assert.deepEqual(state.saved[3].metadata.webSources, [])
  assert.equal(state.calls[3].tools?.length ?? 0, 0)
  assert.equal(search.mock.callCount(), 1)
  const [url, options] = search.mock.calls[0].arguments
  assert.equal(url, 'https://api.keenable.ai/v1/search')
  assert.deepEqual(JSON.parse(options.body), { query: '公开关键词', max_results: 6, snippet_max_length: 1000 })
  assert.ok(!state.failed)
})

function mockGateway(t, parts) {
  const requests = []
  const scope = state.scope
  state.scope = emptyScope()
  state.provider = createGateway({
    apiKey: 'offline',
    baseURL: 'https://offline.invalid',
    fetch: async (_, init) => {
      requests.push(JSON.parse(init.body))
      const events = [
        { type: 'stream-start', warnings: [] },
        ...parts,
        {
          type: 'finish',
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } }
        }
      ]
      return new Response(events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join(''), {
        headers: { 'Content-Type': 'text/event-stream' }
      })
    }
  })
  t.after(() => {
    state.scope = scope
    delete state.provider
  })
  return requests
}

test('聊天流不发送通用推理、think 标签内容或模型私有元数据，正文仍然可读', async (t) => {
  mockGateway(t, [
    { type: 'reasoning-start', id: 'r' },
    { type: 'reasoning-delta', id: 'r', delta: '禁止发送的推理' },
    { type: 'reasoning-end', id: 'r' },
    { type: 'text-start', id: 'a', providerMetadata: { google: { thoughtSignature: '禁止发送的签名' } } },
    { type: 'text-delta', id: 'a', delta: '<thi' },
    { type: 'text-delta', id: 'a', delta: 'nk>禁止发送的标签内容</think>公开正文' },
    { type: 'text-end', id: 'a' }
  ])
  const response = await (await send('private-reasoning', 0, undefined, undefined, 'openai/gpt-5.4')).text()
  assert.match(response, /公开正文/)
  assert.doesNotMatch(response, /禁止发送|reasoning-|data-thinking-summary/)
})

test('普通和选库回答跨文本块隐藏推理，跨块拆分标签也只返回公开摘要与正文', async (t) => {
  state.history = []
  t.after(() => delete state.history)
  const blocks = ['开头<think>内部一', '内部二</think>中间<thi', 'nk>内部三</th', 'ink>结尾[K1] 1 < 2 <']
  mockGateway(t, [
    { type: 'raw', rawValue: { type: 'response.reasoning_summary_text.delta', delta: '公开摘要' } },
    ...blocks.flatMap((delta, i) => [
      { type: 'text-start', id: String(i) },
      { type: 'text-delta', id: String(i), delta },
      { type: 'text-end', id: String(i) }
    ])
  ])
  for (const mode of ['off', 'strict']) {
    if (mode === 'strict') state.scope = { ...emptyScope(), knowledgeMode: mode, baseIds: ['kb'] }
    const response = await (await send('blocks-' + mode, 0, undefined, undefined, 'openai/gpt-5.4')).text()
    const { data } = await getAiMessages('chat')
    const replay = JSON.parse(data.messages.at(-1).parts)
    const events = response
      .split('\n')
      .filter((line) => line.startsWith('data: {'))
      .map((line) => JSON.parse(line.slice(6)))
    const visible = mode === 'strict' ? '开头中间结尾〔1〕 1 < 2 <' : '开头中间结尾[K1] 1 < 2 <'
    assert.doesNotMatch(response + JSON.stringify(data), /内部|<thi|think>/)
    assert.match(response, /公开摘要/)
    assert.equal(
      events
        .filter((e) => e.type === 'text-delta')
        .map((e) => e.delta)
        .join(''),
      visible
    )
    assert.equal(
      replay
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join(''),
      visible
    )
  }
})

test('实时流和历史都保留正文引用与来源，移除引用来源中的供应商签名', async (t) => {
  state.history = []
  t.after(() => delete state.history)
  const source = {
    type: 'source',
    sourceType: 'url',
    id: '1',
    url: 'https://offline.invalid/reference',
    providerMetadata: { google: { thoughtSignature: '内部签名' } }
  }
  mockGateway(t, [
    { type: 'text-start', id: 'a' },
    { type: 'text-delta', id: 'a', delta: '公开正文' },
    { type: 'text-end', id: 'a', citations: [{ source, citedText: '引文' }] }
  ])
  const response = await (await send('citation-signature')).text()
  const { data } = await getAiMessages('chat')
  for (const output of [response, data.messages.at(-1).parts]) {
    assert.match(output, /引文/)
    assert.match(output, /offline.invalid\/reference/)
    assert.doesNotMatch(output, /内部签名|providerMetadata/)
  }
})

test('历史消息接口过滤旧推理、私有元数据和推理附件，保留正文和工具结果', async (t) => {
  state.history = [
    {
      role: 'assistant',
      id: 'legacy',
      metadata: JSON.stringify({
        turnId: 'old',
        notice: '已完成',
        reasoning: '内部明细',
        providerMetadata: { private: '内部签名' }
      }),
      parts: JSON.stringify([
        { type: 'reasoning', text: '内部推理' },
        { type: 'reasoning-file', url: '内部附件' },
        { type: 'custom', kind: 'private.reasoning', providerMetadata: { reasoning: '内部数据' } },
        {
          type: 'text',
          text: '<think>内部思考',
          providerMetadata: { google: { thoughtSignature: '内部签名' } }
        },
        { type: 'text', text: '内部续段</think>公开正文<thi' },
        { type: 'text', text: 'nk>内部二</thi' },
        { type: 'text', text: 'nk>结尾<' },
        {
          type: 'dynamic-tool',
          toolName: 'web_search',
          output: '公开结果',
          callProviderMetadata: { secret: '内部调用' }
        }
      ])
    }
  ]
  t.after(() => delete state.history)
  const { data } = await getAiMessages('chat')
  assert.match(data.messages[0].parts, /公开正文/)
  assert.match(data.messages[0].parts, /结尾</)
  assert.equal(JSON.parse(data.messages[0].metadata).notice, '已完成')
  assert.match(data.messages[0].parts, /公开结果/)
  assert.doesNotMatch(JSON.stringify(data), /内部/)
})

test('OpenAI 公开摘要随正文流式返回，回放只保留公开文本，模型只请求一次', async (t) => {
  state.history = []
  t.after(() => delete state.history)
  const summary = (delta) => ({
    type: 'raw',
    rawValue: { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', summary_index: 0, delta }
  })
  const requests = mockGateway(t, [
    summary('  '),
    summary('公开摘要'),
    { type: 'raw', rawValue: { type: 'response.reasoning_text.delta', delta: '私有数据' } },
    { type: 'reasoning-start', id: 'rs_1:0' },
    { type: 'reasoning-delta', id: 'rs_1:0', delta: '私有数据' },
    { type: 'reasoning-end', id: 'rs_1:0' },
    { type: 'text-start', id: 'a' },
    { type: 'text-delta', id: 'a', delta: '回答内容' },
    { type: 'text-end', id: 'a' },
    summary('后续片段')
  ])
  const response = await (await send('summary', 0, undefined, undefined, 'openai/gpt-5.4')).text()
  assert.match(response, /公开摘要[\s\S]*回答内容[\s\S]*后续片段/)
  assert.doesNotMatch(response, /私有数据|reasoning-/)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].includeRawChunks, true)
  assert.equal(requests[0].providerOptions.openai.reasoningSummary, 'auto')
  const { data } = await getAiMessages('chat')
  const replay = JSON.parse(data.messages.at(-1).parts)
  assert.deepEqual(
    replay.filter((p) => p.type === 'data-thinking-summary'),
    [{ type: 'data-thinking-summary', data: '公开摘要后续片段' }]
  )
  assert.doesNotMatch(JSON.stringify(data), /私有数据/)
})

test('知识库回答中 Gemini 公开摘要与正文、引用独立，签名和未确认的片段不发送', async (t) => {
  const requests = mockGateway(t, [
    {
      type: 'raw',
      rawValue: {
        candidates: [
          {
            content: {
              parts: [{ thought: true, text: '核对公开摘要', thoughtSignature: '私有签名' }, { text: '私有测试标记' }]
            }
          }
        ]
      }
    },
    {
      type: 'raw',
      rawValue: {
        event_type: 'step.delta',
        delta: { type: 'thought_summary', content: { type: 'text', text: '随后检查依据' } }
      }
    },
    {
      type: 'raw',
      rawValue: {
        event_type: 'step.delta',
        delta: { type: 'thought_signature', content: { type: 'text', text: '私有凭据' } }
      }
    },
    { type: 'raw', rawValue: { type: 'response.reasoning_summary_text.delta', delta: '私有错配事件' } },
    { type: 'reasoning-start', id: 'r' },
    { type: 'reasoning-delta', id: 'r', delta: '私有推理' },
    { type: 'reasoning-end', id: 'r' },
    { type: 'text-start', id: 'a' },
    { type: 'text-delta', id: 'a', delta: '按手册操作[K1]' },
    { type: 'text-end', id: 'a' }
  ])
  state.scope = { ...emptyScope(), knowledgeMode: 'strict', scopeRevision: 1, baseIds: ['kb'] }
  const response = await (await send('gemini-summary', 1, undefined, undefined, 'google/gemini-2.5-flash')).text()
  assert.match(response, /核对公开摘要[\s\S]*随后检查依据[\s\S]*按手册操作〔1〕/)
  assert.doesNotMatch(response, /私有/)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].providerOptions.google.thinkingConfig.includeThoughts, true)
  const events = response
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice(6)))
  const messages = await Array.fromAsync(
    readUIMessageStream({ stream: ReadableStream.from(events), terminateOnError: true })
  )
  assert.equal(messages.at(-1).metadata.citations[0].name, '手册')
  assert.equal(messages.at(-1).parts.find((p) => p.type === 'data-thinking-summary').data, '核对公开摘要')
})

test('公开摘要先到时只在第一段非空正文处结束计时，历史保留同一用时', async (t) => {
  state.history = []
  t.after(() => delete state.history)
  mockGateway(t, [
    { type: 'raw', rawValue: { type: 'response.reasoning_summary_text.delta', delta: '摘要内容' } },
    { type: 'text-start', id: 'space' },
    { type: 'text-delta', id: 'space', delta: '  ' },
    { type: 'text-end', id: 'space' },
    { type: 'text-start', id: 'a' },
    { type: 'text-delta', id: 'a', delta: '正文一 ' },
    { type: 'text-delta', id: 'a', delta: '正文二' },
    { type: 'text-end', id: 'a' }
  ])
  const response = await (await send('timer', 0, undefined, undefined, 'openai/gpt-5.4')).text()
  assert.match(response, /thinkingElapsedMs[\s\S]*摘要内容[\s\S]*"delta":" +"[\s\S]*thinkingDurationMs[\s\S]*正文一/)
  const events = response
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice(6)))
  const durations = events.filter((e) => e.type === 'message-metadata' && e.messageMetadata.thinkingDurationMs >= 0)
  assert.equal(durations.length, 1)
  const { data } = await getAiMessages('chat')
  assert.equal(
    JSON.parse(data.messages.at(-1).metadata).thinkingDurationMs,
    durations[0].messageMetadata.thinkingDurationMs
  )
})

test('按已清空范围的版本保存普通问答，30 KiB 图片后的追问仍能带上前一轮', async (t) => {
  const original = state.scope
  state.history = []
  t.after(() => {
    state.scope = original
    delete state.history
  })
  state.scope = { ...emptyScope(), needsReselection: true, knowledgeMode: 'strict', scopeRevision: 1 }
  const blocked = await send('removed-base', 1)
  assert.equal(blocked.status, 409)
  assert.match(await blocked.text(), /范围已更新/)
  assert.equal(state.history.length, 0)
  state.scope = { ...emptyScope(), scopeRevision: 2 }
  const parts = [
    {
      type: 'file',
      mediaType: 'image/png',
      url: 'data:image/png;base64,' + Buffer.alloc(30 * 1024).toString('base64')
    },
    { type: 'text', text: '看看这张图' }
  ]
  assert.equal((await send('photo', 2, undefined, parts)).status, 400)
  const bytes = Buffer.alloc(30 * 1024)
  const stored = {
    ...parts[0],
    url: `/api/chat/attachments?message=photo&file=${Date.now()}-0-${bytes.length}-${hash('sha256', bytes)}`
  }
  const key = chatObjectKey('A', 'chat', 'photo', stored)
  mockBucket(t, new Map([[key, bytes]]))
  const initial = await send('photo', 2, undefined, [stored, parts[1]])
  assert.equal(initial.status, 200)
  assert.doesNotMatch(await initial.text(), /"type":"error"/)
  assert.equal(JSON.parse(state.history[0].parts)[0].url, stored.url)
  assert.doesNotMatch(state.history[0].parts, /base64|Signature/)
  assert.deepEqual(
    state.history.map((row) => JSON.parse(row.metadata).scopeRevision),
    [2, 2]
  )
  const followUp = await send('follow-up', 2)
  assert.doesNotMatch(await followUp.text(), /"type":"error"/)
  const history = JSON.stringify(state.calls.at(-1).prompt)
  assert.match(history, /看看这张图/)
  assert.match(history, /模拟回复/)
  assert.doesNotMatch(history, /api\/chat\/attachments/)
  const legacy = { role: 'user', id: 'photo', parts }
  assert.deepEqual(await modelMessage('A', 'chat', legacy, true), legacy)
})

test('额度预占期间删除资料，回答模型调用次数为零，释放预占并且不保存回答', async (t) => {
  const before = { ...state }
  t.after(() => Object.assign(state, before))
  state.scope = { ...emptyScope(), knowledgeMode: 'strict', scopeRevision: 1, baseIds: ['kb'] }
  const calls = state.calls.length
  const saves = state.saved.length
  state.onReserve = () => {
    state.deleted = 'v1'
  }
  t.after(() => {
    delete state.onReserve
    delete state.deleted
  })
  const response = await (await send('deleted-during-reserve', 1)).text()
  assert.match(response, /资料已删除/)
  assert.doesNotMatch(response, /模拟回复|私有示例原文/)
  assert.equal(state.calls.length, calls)
  assert.equal(state.saved.length, saves)
  assert.equal(state.actual.released, true)
})

test('回答网关明确拒绝建流才释放额度，未知错误保留预占', async (t) => {
  const before = { ...state }
  t.after(() => {
    Object.assign(state, before)
    delete state.provider
  })
  state.scope = { ...emptyScope(), knowledgeMode: 'strict', scopeRevision: 1, baseIds: ['kb'] }
  const saves = state.saved.length
  for (const status of [429, 502]) {
    state.provider = createGateway({
      apiKey: 'offline',
      baseURL: 'https://offline.invalid',
      fetch: async () =>
        Response.json({ error: { message: 'internal test error', type: 'rate_limit_exceeded' } }, { status })
    })
    const response = await (await send('gateway-' + status, 1)).text()
    assert.match(response, status === 429 ? /回答模型繁忙/ : /生成回复失败/)
    assert.doesNotMatch(response, /internal test error/)
    assert.equal(state.actual.released, status === 429)
    assert.equal(state.saved.length, saves)
  }
})

function applyForUpload(body) {
  return authorize(new Request('https://app.invalid/api/knowledge/uploads', { method: 'POST', body }))
}

test('上传申请按字节限制为 16 KiB，超过一个字节就拒绝，后续接口仍保留原限制', async () => {
  state.user = 'A'
  const data = JSON.stringify({
    name: '测试.pdf',
    requestId: 'large-selection',
    baseId: 'manuals',
    digest: 'a'.repeat(64),
    size: 1000,
    preparation: 'worker-cloud',
    pdfSelection: { pageCount: 2000, pages: Array.from({ length: 1999 }, (_, i) => i + 2) }
  })
  const body = data + ' '.repeat(16 * 1024 - Buffer.byteLength(data))
  assert.equal((await applyForUpload(body)).status, 200)
  assert.equal((await applyForUpload(body + ' ')).status, 413)
  const req = new Request('https://app.invalid/api/knowledge/versions/task/process', {
    method: 'POST',
    body: JSON.stringify({ offset: 0 }).padEnd(1025)
  })
  assert.equal((await processBatch(req, { params: Promise.resolve({ id: 'task' }) })).status, 413)
})

test('分批处理向浏览器传递限流和向上取整的等待秒数', async (t) => {
  const { HttpError } = await import('@/lib/http')
  state.user = 'A'
  t.mock.method(imports, 'processVersion', async (...args) => {
    assert.deepEqual(args, ['A', 'task', 16, true])
    throw Object.assign(new HttpError(429, '向量服务繁忙'), { retryAfterMs: 1250 })
  })
  const req = new Request('https://app.invalid/api/knowledge/versions/task/process', {
    method: 'POST',
    body: JSON.stringify({ offset: 16, resume: true })
  })
  const response = await processBatch(req, { params: Promise.resolve({ id: 'task' }) })
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('Retry-After'), '2')
  assert.equal((await response.json()).code, 429)
})

test('上传申请拒绝非法选页和无关内容，原件页数不符时停止在外发前', async (t) => {
  state.user = 'A'
  state.onCloudRequest = t.mock.fn(assert.fail)
  t.after(() => delete state.onCloudRequest)
  const original = pdfSample(['one', 'two', 'three'])
  const input = {
    name: '三页.pdf',
    requestId: 'invalid-selection',
    baseId: 'manuals',
    digest: hash('sha256', original),
    size: original.length,
    preparation: 'worker-cloud',
    pdfSelection: { pageCount: 3, pages: [2] }
  }
  const apply = (change) => applyForUpload(JSON.stringify({ ...input, ...change }))
  for (const pages of [[], [1, 2, 3], [2, 2], [3, 2], [1.5], [0], [4], ['2']]) {
    assert.equal((await apply({ pdfSelection: { pageCount: 3, pages } })).status, 400)
  }
  for (const change of [
    { preparation: 'worker' },
    { name: '表单.docx' },
    { text: '正文' },
    { pdfSelection: { ...input.pdfSelection, reasons: ['扫描件'] } },
    { pdfSelection: { ...input.pdfSelection, pageCount: 2001 } },
    { pdfSelection: { pages: [2] } }
  ]) {
    assert.equal((await apply(change)).status, 400)
  }
  const response = await apply({ pdfSelection: { pageCount: 4, pages: [2] } })
  assert.equal(response.status, 200)
  const { data: ticket } = await response.json()
  uploads.objects.set(new URL(ticket.url).pathname.slice(1), original)
  const result = await recognize(new Request('https://app.invalid'), {
    params: Promise.resolve({ id: ticket.versionId })
  })
  assert.equal(result.status, 400)
  assert.match((await result.json()).msg, /页数/)
  assert.equal(state.onCloudRequest.mock.callCount(), 0)
})

// 扫描页没有文字层。在页面底部 50 × 40 格中涂黑一格，缩小后可从像素位置读回原页码。
function markedScan(n) {
  const x = ((n - 1) % 50) * 8
  const y = (39 - Math.floor((n - 1) / 50)) * 8
  return { drawing: scanDrawing + `${x} ${y} 8 8 re f` }
}

async function scanNumbers(file) {
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()) })
  try {
    const pdf = await task.promise
    const numbers = []
    const { context } = pdf.canvasFactory.create(77, 99)
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i)
      const viewport = page.getViewport({ scale: 1 / 8 })
      await page.render({ canvasContext: context, viewport }).promise
      const pixels = context.getImageData(0, 59, 50, 40).data
      numbers.push(pixels.findIndex((value) => value < 128) / 4 + 1)
      page.cleanup()
    }
    return numbers
  } finally {
    await task.destroy()
  }
}

test('云端部分页面识别失败时 Worker 仍报告实际消耗，保留失败提示且不重传', async (t) => {
  state.user = 'A'
  t.after(() => delete state.onCloudRequest)
  const calls = []
  state.onCloudRequest = async (_, init) => {
    calls.push(init.method)
    if (init.method === 'POST') return Response.json({ id: 'partial' })
    return Response.json({
      job: { id: 'partial', status: 'COMPLETED', usage: { credits: 9 } },
      markdown: {
        pages: [
          { page_number: 1, success: true, markdown: '正文' },
          { page_number: 2, success: false }
        ]
      }
    })
  }
  const file = new File([pdfSample(['one', 'two'])], '失败.pdf')
  const target = { name: file.name, baseId: 'manuals', requestId: 'partial-pages' }
  const request = async (url, init) => {
    if (url === '/api/knowledge/uploads') return applyForUpload(init.body)
    if (init.method === 'PUT') {
      uploads.objects.set(new URL(url).pathname.slice(1), new Uint8Array(await init.body.arrayBuffer()))
      return new Response()
    }
    assert.ok(url.endsWith('/recognize'))
    return recognize(new Request('https://app.invalid'), { params: Promise.resolve({ id: url.split('/').at(-2) }) })
  }
  const updates = []
  await assert.rejects(
    importFile({ file, target, mode: 'cloud', cloudSource: 'site' }, (update) => updates.push(update), request),
    /未能完整解析/
  )
  assert.deepEqual(
    updates.filter((u) => u.usage),
    [{ stage: 'cloud', usage: { source: 'site', credits: 9 } }]
  )
  assert.deepEqual(calls, ['POST', 'GET'])
})

test('自动导入 2,000 页 PDF，通过上传路由分别只发奇数页和第 2 至 2,000 页，合并后按原页预览', async (t) => {
  useNodePdf(t)
  state.user = 'A'
  t.after(() => delete state.onCloudRequest)
  const numbers = Array.from({ length: 2000 }, (_, i) => i + 1)
  for (const selected of [numbers.filter((n) => n % 2), numbers.slice(1)]) {
    const scans = new Set(selected)
    const original = pdfSample(numbers.map((n) => (scans.has(n) ? markedScan(n) : 'local' + n)))
    const file = new File([original], '手册.pdf')
    const target = { name: file.name, baseId: 'manuals', requestId: 'scans-' + selected.length }
    const sent = []
    state.onCloudRequest = async (url, init) => {
      if (init.method === 'POST' && url.endsWith('/parse/upload')) {
        sent.push(await scanNumbers(init.body.get('file')))
        return Response.json({ id: 'scan' })
      }
      assert.equal(init.method, 'GET')
      assert.equal(url, 'https://api.cloud.llamaindex.ai/api/v2/parse/scan?expand=markdown,usage')
      const pages = selected.map((n, i) => ({ page_number: i + 1, success: true, markdown: 'cloud' + n }))
      return Response.json({ job: { id: 'scan', status: 'COMPLETED' }, markdown: { pages } })
    }
    const request = async (url, init) => {
      if (init.method === 'PUT') {
        assert.equal(new URL(url).origin, 'https://offline.invalid')
        uploads.objects.set(new URL(url).pathname.slice(1), new Uint8Array(await init.body.arrayBuffer()))
        return new Response()
      }
      if (url === '/api/knowledge/uploads') {
        assert.deepEqual(JSON.parse(init.body), {
          ...target,
          size: file.size,
          digest: hash('sha256', original),
          preparation: 'worker-cloud',
          pdfSelection: { pageCount: 2000, pages: selected }
        })
        return applyForUpload(init.body)
      }
      const req = new Request(new URL(url, 'https://app.invalid'), init)
      const [, id, action] = url.match(
        /^\/api\/knowledge\/(?:uploads|versions)\/([^/]+)\/(recognize|complete|process)$/
      )
      const route = { recognize, complete, process: processBatch }[action]
      return route(req, { params: Promise.resolve({ id }) })
    }
    const result = await importFile({ file, target, mode: 'auto' }, () => {}, request)
    assert.equal(result.status, 'ready')
    assert.deepEqual(sent, [selected])
    const expected = numbers.map((n) => (scans.has(n) ? 'cloud' : 'local') + n)
    const full = await uploads.preview('A', result.versionId)
    assert.equal(full.pages, 2000)
    assert.deepEqual(full.text.split('\n'), expected)
    assert.equal((await uploads.preview('A', result.versionId, 2000)).text, expected.at(-1))
  }
})

test('Worker 经签名直传、确认分片和批次路由完成索引，核对中文原文', async (t) => {
  mockStorageConfig(t)
  t.mock.method(uploads.files, 'sign', documentStorage.sign)
  const file = new File([pdfSample(['中文手册', '第二页'])], '说明.pdf', { type: 'application/pdf' })
  const target = { baseId: 'manuals', requestId: 'request1', name: file.name }
  const stages = []
  let version
  const request = async (url, init) => {
    const req = new Request(new URL(url, 'https://app.invalid'), init)
    if (url === '/api/knowledge/uploads') return authorize(req)
    if (init.method === 'PUT') {
      const location = new URL(req.url)
      assert.equal(location.origin, 'https://offline.invalid')
      assert.match(location.pathname, /^\/rag\/staging\/[\w-]+$/)
      version = location.pathname.split('/').at(-1)
      assert.equal(req.credentials, 'omit')
      assert.equal(req.headers.get('Content-Type'), file.type)
      const bytes = new Uint8Array(await req.arrayBuffer())
      const hash = await crypto.subtle.digest('SHA-256', bytes)
      assert.equal(req.headers.get('x-amz-checksum-sha256'), Buffer.from(hash).toString('base64'))
      uploads.objects.set(location.pathname.slice(1), bytes)
      return new Response(null, { status: 200 })
    }
    if (url === '/api/knowledge/versions/' + version + '/process')
      return processBatch(req, { params: Promise.resolve({ id: version }) })
    assert.equal(url, '/api/knowledge/uploads/' + version + '/complete')
    return complete(req, { params: Promise.resolve({ id: version }) })
  }
  state.user = 'A'
  t.mock.method(pluginFor(file.name), 'read', async (f) => readSample(f.name, new Uint8Array(await f.arrayBuffer())))
  const result = await importFile({ file, target, mode: 'browser' }, (label) => stages.push(label), request)
  assert.ok(stages.some(({ stage }) => stage === 'submit'))
  assert.equal(result.versionId, version)
  assert.equal(result.status, 'ready')
  await imports.processVersion('A', version, 0)
  assert.equal(uploads.docs.get(result.documentId).activeVersionId, version)
  assert.equal((await uploads.preview('A', version)).text, '中文手册\n第二页')
  await assert.rejects(uploads.preview('B', version), { status: 404 })
})

function mockStorageConfig(t) {
  const previous = process.env
  process.env = {
    ...previous,
    AWS_ACCESS_KEY_ID: 'test',
    AWS_SECRET_ACCESS_KEY: 'test',
    AWS_ENDPOINT_URL_S3: 'https://offline.invalid',
    AWS_REGION: 'us-east-1'
  }
  t.after(() => {
    process.env = previous
  })
}

function mockBucket(t, objects) {
  mockStorageConfig(t)
  t.mock.method(getChatAttachments(), 'download', async (key) => {
    const bytes = objects.get(key)
    if (!bytes) throw new Error('missing')
    return new Blob([bytes])
  })
}

test('浏览器直传聊天附件，应用只收到元数据，预览只允许未删除消息的本人访问', async (t) => {
  const before = { ...state }
  Object.assign(state, { user: 'A', scope: emptyScope(), history: [] })
  t.after(() => {
    delete state.history
    delete state.removed
    Object.assign(state, before)
  })
  const objects = new Map()
  mockBucket(t, objects)
  const bytes = Buffer.from('example')
  const draft = {
    id: 'chat-turn',
    role: 'user',
    parts: [
      {
        type: 'file',
        filename: 'A.txt',
        mediaType: 'text/plain',
        url: 'blob:local-preview',
        localFile: new File([bytes], 'test.txt', { type: 'text/plain' })
      },
      {
        type: 'file',
        filename: 'B.txt',
        mediaType: 'text/plain',
        url: 'blob:local-preview',
        localFile: new File([bytes], 'test.txt', { type: 'text/plain' })
      },
      { type: 'text', text: '总结' }
    ]
  }
  let refs, tickets
  const request = async (url, init) => {
    if (init.method === 'PUT') {
      const target = new URL(url)
      assert.match(target.pathname, /^\/uploads\/messages\/chat-turn\/[a-f0-9]{64}$/)
      assert.equal(init.body, draft.parts[objects.size].localFile)
      assert.equal(init.credentials, 'omit')
      assert.equal(init.referrerPolicy, 'no-referrer')
      assert.equal(init.redirect, 'error')
      assert.equal(init.headers['Content-Type'], 'text/plain')
      assert.equal(init.headers['x-amz-checksum-sha256'], Buffer.from(hash('sha256', bytes), 'hex').toString('base64'))
      const received = Buffer.from(await init.body.arrayBuffer())
      assert.deepEqual(received, bytes)
      objects.set(target.pathname.slice('/uploads/'.length), received)
      return new Response()
    }
    assert.doesNotMatch(init.body, /localFile|blob:|base64|Signature|example|ZXhhbXBsZQ/)
    const req = new Request(new URL(url, 'https://offline.invalid'), init)
    if (url === '/api/chat/attachments') {
      const signed = await authorizeChat(req)
      assert.equal(signed.status, 200)
      tickets = await signed.clone().json()
      return signed
    }
    assert.equal(url, '/api/chat')
    refs = JSON.parse(init.body).message.parts
    return POST(req)
  }
  const stages = []
  const transport = createChatTransport(request, (stage) => stages.push(stage))
  const stream = await transport.sendMessages({
    chatId: 'chat',
    messages: [draft],
    body: { scopeRevision: 0 },
    trigger: 'submit-message'
  })
  for await (const chunk of stream) assert.notEqual(chunk.type, 'error')
  assert.deepEqual(stages, [true, false])
  assert.equal(draft.parts[0].url, 'blob:local-preview')
  assert.equal(objects.size, 2)
  assert.equal(state.history.length, 2)
  assert.deepEqual(JSON.parse(state.history[0].parts), refs)
  assert.notEqual(refs[0].url, refs[1].url)
  const preview = (url) => previewChat(new Request('https://app.invalid' + url))
  for (const i of [0, 1]) {
    const result = await preview(refs[i].url)
    assert.equal(result.status, 307)
    assert.match(result.headers.get('cache-control'), /no-store/)
    const location = new URL(result.headers.get('location'))
    assert.equal(location.pathname, new URL(tickets[i].url).pathname)
    assert.equal(location.searchParams.get('X-Amz-Expires'), '60')
  }
  assert.equal((await preview(refs[0].url.replace('-0-', '-3-'))).status, 404)
  const saved = { ...draft, parts: refs }
  await assert.rejects(modelMessage('A', 'another', saved), { status: 503 })
  await assert.rejects(modelMessage('A', 'chat', { ...saved, id: 'different' }), { status: 400 })
  state.user = 'B'
  assert.equal((await preview(refs[0].url)).status, 404)
  await assert.rejects(modelMessage('B', 'chat', saved), { status: 503 })
  state.user = 'A'
  state.removed = true
  assert.equal((await preview(refs[0].url)).status, 404)
  state.removed = false
  objects.set(chatObjectKey('A', 'chat', draft.id, refs[0]), Buffer.from('altered'))
  const corrupt = await send(draft.id, 0, undefined, refs)
  assert.equal(corrupt.status, 400)
  assert.match(await corrupt.text(), /内容不一致/)
  assert.equal(state.history.length, 2)
})

test('聊天附件授权检查登录、会话、选库、媒体类型、文件大小和请求大小', async (t) => {
  const before = { ...state }
  t.after(() => Object.assign(state, before))
  const file = { mediaType: 'image/png', size: 1, digest: '0'.repeat(64) }
  const post = (props = {}) =>
    authorizeChat(
      new Request('https://app.invalid/api/chat/attachments', {
        method: 'POST',
        body: JSON.stringify({ id: 'chat', turnId: 'u', files: [file], scopeRevision: 0, ...props })
      })
    )
  state.user = null
  assert.equal((await post()).status, 401)
  state.user = 'B'
  assert.equal((await post()).status, 404)
  state.user = 'A'
  state.scope = { ...emptyScope(), knowledgeMode: 'strict', scopeRevision: 1, bases: [{ id: 'kb' }] }
  assert.equal((await post()).status, 409)
  assert.equal((await post({ scopeRevision: 1 })).status, 400)
  for (const bad of [{ size: 0 }, { size: 1024 * 1024 + 1 }, { mediaType: 'text/html' }, { digest: 'bad' }])
    assert.equal((await post({ files: [{ ...file, ...bad }] })).status, 400)
  assert.equal((await post({ files: Array(21).fill(file) })).status, 400)
  assert.equal((await post({ turnId: '../bad' })).status, 400)
  assert.equal((await post({ extra: 'x'.repeat(32768) })).status, 413)
  state.scope = emptyScope()
  mockBucket(t, new Map())
  const signed = await post({ files: Array(20).fill(file) })
  assert.equal(signed.status, 200)
  const tickets = await signed.json()
  assert.equal(tickets.length, 20)
  assert.match(tickets[19].reference, /-19-1-/)
})

test('20 张图片可一起进入默认模型，上下文不足时在读回附件、写入消息前拒绝', async (t) => {
  const before = { ...state }
  t.after(() => Object.assign(state, before))
  Object.assign(state, { user: 'A', scope: emptyScope(), calls: [], saved: [] })
  const objects = new Map()
  mockBucket(t, objects)
  const bytes = Buffer.from('test-image')
  const parts = Array.from({ length: 20 }, (_, index) => ({
    type: 'file',
    mediaType: 'image/png',
    url: `/api/chat/attachments?message=batch&file=${Date.now()}-${index}-${bytes.length}-${hash('sha256', bytes)}`
  }))
  const small = await send('batch', 0, undefined, parts)
  assert.equal(small.status, 400)
  assert.match(await small.text(), /上下文/)
  assert.equal(state.seen.has('batch'), false)
  for (const part of parts) objects.set(chatObjectKey('A', 'chat', 'batch', part), bytes)
  const response = await send('batch', 0, undefined, parts, 'deepseek/deepseek-v4.1-flash-1214')
  assert.equal(response.status, 200)
  assert.match(await response.text(), /模拟回复/)
  assert.equal(state.calls[0].prompt.find((message) => message.role === 'user').content.length, 20)
})

test('大附件读回后检查实际类型，旧图片仍能预览和追问', async (t) => {
  const objects = new Map()
  mockBucket(t, objects)
  const oldUser = state.user
  state.user = 'A'
  t.after(() => {
    state.user = oldUser
    delete state.history
  })
  function sample(mediaType, signature) {
    const bytes = Buffer.alloc(1024 * 1024 + 1)
    bytes.write(signature, 'latin1')
    const part = {
      type: 'file',
      mediaType,
      url: `/api/chat/attachments?message=large&file=${Date.now()}-14-${bytes.length}-${hash('sha256', bytes)}`
    }
    objects.set(chatObjectKey('A', 'chat', 'large', part), bytes)
    return { id: 'large', role: 'user', parts: [part] }
  }
  for (const [type, signature] of [
    ['video/mp4', '0000ftypavif'],
    ['application/pdf', '\x89PNG'],
    ['audio/mpeg', '%PDF-1.7']
  ]) {
    await assert.rejects(modelMessage('A', 'chat', sample(type, signature)), /与文件类型不符/)
  }
  for (const [type, signature] of [
    ['application/pdf', '%PDF-1.7'],
    ['audio/wav', 'RIFF0000WAVE'],
    ['audio/mpeg', 'ID3'],
    ['audio/ogg', 'OggS'],
    ['audio/mp4', '0000ftypM4A '],
    ['video/mp4', '0000ftypisom'],
    ['video/webm', '\x1a\x45\xdf\xa3']
  ]) {
    const restored = await modelMessage('A', 'chat', sample(type, signature))
    assert.ok(restored.parts[0].url.startsWith(`data:${type};base64,`))
  }
  const old = sample('image/png', '\x89PNG')
  state.history = [{ ...old, parts: JSON.stringify(old.parts) }]
  assert.equal((await send(old.id, 0, undefined, old.parts)).status, 400)
  const preview = await previewChat(new Request('https://app.invalid' + old.parts[0].url))
  assert.equal(preview.status, 307)
  const restored = await modelMessage('A', 'chat', old, true)
  assert.ok(restored.parts[0].url.startsWith('data:image/png;base64,'))
})

test('过期上传不能用于新消息，既有消息仍可回放，文本附件按原始字节计入上下文', async (t) => {
  const bytes = Buffer.alloc(1200, 65)
  const part = {
    type: 'file',
    mediaType: 'text/plain',
    url: `/api/chat/attachments?message=stored&file=${Date.now() - 86400000}-0-${bytes.length}-${hash('sha256', bytes)}`
  }
  const msg = { id: 'stored', role: 'user', parts: [part] }
  mockBucket(t, new Map([[chatObjectKey('A', 'chat', 'stored', part), bytes]]))
  await assert.rejects(modelMessage('A', 'chat', msg), { status: 400 })
  const restored = await modelMessage('A', 'chat', msg, true)
  const { estimateMessageTokens } = await import('@/app/api/chat/context')
  assert.equal(estimateMessageTokens(restored.parts), estimateMessageTokens(msg.parts))
  assert.equal(restored.parts[0].url, 'data:text/plain;base64,' + bytes.toString('base64'))
})

test('PDF 确认路由限制页面数据大小，浏览器提取的正文进入索引后可回看', async () => {
  state.user = 'A'
  const raw = pdfSample(['中文原文'])
  const file = new File([raw], '浏览器.pdf', { type: 'application/pdf' })
  const digest = await getFileHash(file)
  uploads.files.sign = async () => ({ url: 'https://offline.invalid/sample', method: 'PUT', headers: {} })
  const ticket = await imports.authorize('A', {
    name: file.name,
    requestId: 'browser-1',
    baseId: 'manuals',
    size: file.size,
    digest,
    preparation: 'worker'
  })
  const id = ticket.versionId
  uploads.objects.set('rag/staging/' + id, raw)
  const confirm = async (body) =>
    complete(
      new Request('https://app.invalid/api/knowledge/uploads/' + id + '/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }),
      { params: Promise.resolve({ id }) }
    )
  assert.equal((await confirm({ data: 'a'.repeat(1500001) })).status, 413)
  assert.equal((await confirm(makePlan(file.name, [{ page: 1, text: '中文原文' }], digest))).status, 200)
  const batch = (offset) =>
    processBatch(
      new Request('https://app.invalid/api/knowledge/versions/' + id + '/process', {
        method: 'POST',
        body: JSON.stringify({ offset })
      }),
      { params: Promise.resolve({ id }) }
    )
  assert.equal((await batch(-1)).status, 400)
  state.user = 'B'
  assert.equal((await batch(0)).status, 404)
  state.user = 'A'
  assert.equal((await batch(1)).status, 409)
  assert.equal((await (await batch(0)).json()).data.status, 'ready')
  const embedded = uploads.calls.length
  assert.equal((await batch(16)).status, 409)
  assert.equal((await (await batch(0)).json()).data.status, 'ready')
  assert.equal(uploads.calls.length, embedded)
  assert.equal((await uploads.preview('A', id)).text, '中文原文')
})

test('附件提交前使用服务端模型窗口，超出时不申请轮次也不调用模型', async (t) => {
  const before = { ...state }
  Object.assign(state, { user: 'A', scope: emptyScope(), windows: { small: 4608 } })
  t.after(() => {
    delete state.windows
    Object.assign(state, before)
  })
  const calls = state.calls.length
  const result = await send(
    'small-window',
    0,
    undefined,
    [
      {
        type: 'file',
        mediaType: 'image/png',
        url: `/api/chat/attachments?message=small-window&file=${Date.now()}-0-1-${'a'.repeat(64)}`
      },
      { type: 'text', text: '看图' }
    ],
    'small'
  )
  assert.equal(result.status, 400)
  assert.match(await result.text(), /上下文/)
  assert.equal(state.seen.has('small-window'), false)
  assert.equal(state.calls.length, calls)
})

test('恢复旧附件时停止或删除会话，普通聊天不会调用网关', async (t) => {
  const before = { ...state }
  t.after(() => {
    delete state.stopped
    delete state.removed
    delete state.history
    Object.assign(state, before)
  })
  state.scope = emptyScope()
  state.user = 'A'
  const bytes = Buffer.from('example')
  const file = {
    type: 'file',
    mediaType: 'text/plain',
    url: `/api/chat/attachments?message=past&file=${Date.now()}-0-${bytes.length}-${hash('sha256', bytes)}`
  }
  const objects = new Map([[chatObjectKey('A', 'chat', 'past', file), bytes]])
  mockBucket(t, objects)
  for (const flag of ['stopped', 'removed']) {
    state.history = [
      { id: 'past', role: 'user', parts: JSON.stringify([file]) },
      { id: 'answer', role: 'assistant', parts: '[{"type":"text","text":"回复"}]' }
    ]
    const calls = state.calls.length,
      saves = state.saved.length
    t.mock.method(objects, 'get', function (key) {
      state[flag] = true
      return Map.prototype.get.call(this, key)
    })
    const stream = await (await send('cancel-on-read-' + flag)).text()
    assert.equal(state[flag], true)
    assert.match(stream, /"type":"error"/)
    assert.equal(state.calls.length, calls)
    assert.equal(state.saved.length, saves)
    delete state[flag]
    objects.get.mock.restore()
  }
})

test('历史附件永久缺失时省略并提示，当前附件与临时故障仍严格失败', async (t) => {
  const before = { ...state }
  t.after(() => {
    delete state.history
    Object.assign(state, before)
  })
  state.scope = emptyScope()
  state.user = 'A'
  const part = {
    type: 'file',
    mediaType: 'text/plain',
    url: `/api/chat/attachments?message=missing&file=${Date.now()}-0-1-${hash('sha256', 'x')}`
  }
  const user = { id: 'missing', role: 'user', parts: [part] }
  state.history = [
    { ...user, parts: JSON.stringify(user.parts) },
    { id: 'reply', role: 'assistant', parts: '[{"type":"text","text":"回复"}]' }
  ]
  const objects = new Map()
  mockBucket(t, objects)
  await assert.rejects(modelMessage('A', 'chat', user, true, assert.fail), { status: 503 })
  t.mock.method(objects, 'get', () => {
    throw Object.assign(new Error('missing'), { name: 'NoSuchKey' })
  })
  await assert.rejects(modelMessage('A', 'chat', user), { status: 503 })
  const output = await (await send('text-after-missing')).text()
  assert.doesNotMatch(output, /"type":"error"/)
  assert.match(output, /部分历史附件已不存在/)
  assert.match(JSON.stringify(state.calls.at(-1).prompt), /历史附件已不存在/)
  assert.match(state.saved.at(-1).metadata.notice, /本轮已省略/)
})

test('截断、过滤的回答保留原因，回放后不再进入完整历史', async (t) => {
  const before = { ...state }
  t.after(() => {
    delete state.history
    delete state.finishReason
    delete state.deltas
    Object.assign(state, before)
  })
  state.scope = emptyScope()
  state.user = 'A'
  state.history = []
  for (const [reason, notice] of [
    ['length', /长度限制/],
    ['content-filter', /过滤/]
  ]) {
    state.finishReason = reason
    for (const deltas of [['部分回答'], []]) {
      state.deltas = deltas
      const output = await (await send('partial-' + reason + deltas.length)).text()
      assert.match(output, /内容未完成/)
      const saved = state.history.at(-1)
      assert.equal(saved.role, 'assistant')
      const meta = JSON.parse(saved.metadata)
      assert.match(meta.notice, notice)
      assert.equal(meta.answerStatus, 'partial')
      assert.equal(meta.finishReason, reason)
      assert.equal(meta.turnStatus, 'completed')
    }
  }
  delete state.finishReason
  delete state.deltas
  await (await send('after-partial')).text()
  assert.equal(state.calls.at(-1).prompt.filter((m) => m.role === 'assistant').length, 0)
  state.deltas = []
  assert.match(await (await send('empty-stop')).text(), /"type":"error"/)
})

test('两种回答只提交一次。保存失败、已取消或迟到的完成都不能发 finish 或开放引用', async (t) => {
  const before = { ...state }
  t.after(() => {
    delete state.onCommit
    Object.assign(state, before)
  })
  state.user = 'A'
  const saves = state.saved.length
  for (const mode of ['off', 'strict']) {
    state.scope = { ...emptyScope(), knowledgeMode: mode, baseIds: mode === 'off' ? [] : ['kb'] }
    for (const status of ['cancelled', 'failed', 'completed', 'exception']) {
      let attempts = 0
      state.onCommit = async () => {
        attempts++
        if (status === 'exception') throw new Error('db unavailable')
        return { written: false, turnStatus: status }
      }
      const response = await (await send('late-' + mode + status)).text()
      assert.equal(attempts, 1)
      assert.match(response, /模拟回复/)
      assert.match(response, status === 'cancelled' ? /本轮已停止/ : /未保存/)
      assert.doesNotMatch(response, /"type":"finish"|"citations"|db unavailable/)
      if (mode === 'strict') {
        assert.equal(state.actual.released, false)
        assert.equal(state.actual.tokens, 21)
      }
    }
  }
  assert.equal(state.saved.length, saves)
})

test('检索失败提示只有本次写入才能发 finish，可回放并且不调用回答模型', async (t) => {
  const before = { ...state }
  t.after(() => {
    delete state.search
    delete state.onCommit
    delete state.history
    Object.assign(state, before)
  })
  state.user = 'A'
  state.scope = { ...emptyScope(), knowledgeMode: 'strict', scopeRevision: 1, baseIds: ['kb'] }
  state.history = []
  state.search = async () => {
    throw new Error('search failed')
  }
  const calls = state.calls.length
  const output = await (await send('search-failure', 1)).text()
  assert.equal(output.match(/"type":"finish"/g)?.length, 1)
  assert.match(state.history.at(-1).parts, /检索失败/)
  assert.equal(JSON.parse(state.history.at(-1).metadata).turnStatus, 'failed')
  state.onCommit = async () => ({ written: false, turnStatus: 'failed' })
  const late = await (await send('late-search-failure', 1)).text()
  assert.match(late, /未保存/)
  assert.doesNotMatch(late, /"type":"finish"|"citations"/)
  assert.equal(state.calls.length, calls)
})

test('选库回答截断或过滤后不提交、不开放引用，已有用量照常结算', async (t) => {
  const before = { ...state }
  t.after(() => {
    delete state.finishReason
    delete state.interrupted
    Object.assign(state, before)
  })
  state.user = 'A'
  state.scope = { ...emptyScope(), knowledgeMode: 'strict', scopeRevision: 1, baseIds: ['kb'] }
  const saves = state.saved.length
  for (const reason of ['length', 'content-filter']) {
    state.finishReason = reason
    const output = await (await send('strict-' + reason, 1)).text()
    assert.match(output, /回答未完成/)
    assert.doesNotMatch(output, /"type":"finish"|"citations"/)
    assert.equal(state.saved.length, saves)
    assert.equal(state.actual.tokens, 21)
    assert.equal(state.actual.released, false)
  }
  state.interrupted = true
  const interrupted = await (await send('interrupted', 1)).text()
  assert.match(interrupted, /"type":"error"/)
  assert.doesNotMatch(interrupted, /"type":"finish"|"citations"|provider failed/)
  assert.equal(state.saved.length, saves)
  assert.equal(state.actual.tokens, undefined)
  assert.equal(state.actual.released, false)
})

test('回答用量缺一项时不能按另一项的数字结算', async (t) => {
  const before = { ...state }
  t.after(() => {
    delete state.usage
    Object.assign(state, before)
  })
  state.user = 'A'
  state.scope = { ...emptyScope(), knowledgeMode: 'strict', scopeRevision: 1, baseIds: ['kb'] }
  state.usage = { inputTokens: { total: 18 }, outputTokens: {} }
  const output = await (await send('missing-usage', 1)).text()
  assert.match(output, /"type":"finish"/)
  assert.equal(state.actual.released, false)
  assert.equal(state.actual.tokens, undefined)
})

test('浏览器断开后仍提交一次，等待保存时只发送正文，提交完成才开放引用', async (t) => {
  const before = { ...state }
  t.after(() => {
    delete state.onCommit
    Object.assign(state, before)
  })
  state.user = 'A'
  state.scope = { ...emptyScope(), knowledgeMode: 'strict', scopeRevision: 1, baseIds: ['kb'] }
  for (const disconnect of [false, true]) {
    const committed = Promise.withResolvers()
    const pause = Promise.withResolvers()
    let commits = 0
    state.onCommit = async () => {
      commits++
      await pause.promise
      committed.resolve()
    }
    const response = await send('disconnect-' + disconnect, 1)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let output = ''
    while (!output.includes('模拟回复')) {
      const { value, done } = await reader.read()
      assert.equal(done, false)
      output += decoder.decode(value, { stream: true })
    }
    assert.doesNotMatch(output, /"type":"finish"|"citations"/)
    const cancelled = disconnect && reader.cancel()
    pause.resolve()
    await committed.promise
    if (disconnect) await cancelled
    else {
      reader.releaseLock()
      let remaining = ''
      for await (const chunk of response.body) remaining += decoder.decode(chunk, { stream: true })
      assert.match(remaining, /"type":"finish"/)
      assert.match(remaining, /"citations"/)
    }
    assert.equal(commits, 1)
    assert.equal(state.saved.at(-1).turn.turnId, 'disconnect-' + disconnect)
  }
})
