import './offline.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { linkCitations, webSourcesForTurn } = await import('@/app/ai/knowledge/citation-text')
const { latestRequest } = await import('@/app/ai/hooks/latest-request')
const { useInputStore } = await import('@/app/ai/store/input-store')
const { useConversationStore } = await import('@/app/ai/store/conversation-store')
const { attachmentError, attachmentLimit, draftError, uploadInput } = await import('@/app/ai/message-parts')
const { ChatRequestSchema } = await import('@/app/api/chat/request')
const { documentLocation, readExcerpt } = await import('@/app/ai/knowledge/excerpts')
const { documentProgress } = await import('@/app/ai/knowledge/[baseId]/document-progress')

const { createChatTransport } = await import('@/app/ai/[id]/transport')
const { importFile } = await import('@/app/ai/knowledge/import/import-file')
const {
  cancelResult,
  waitingTurn,
  watchRecordedTurn,
  chooseBases,
  interruptedTurn,
  restoreDraft,
  isScopeConflict,
  ordinaryScope,
  prepareTurn,
  replayMessages
} = await import('@/app/ai/context/chat-state')

const selected = { ...chooseBases(ordinaryScope, [{ id: 'A', name: '开发资料' }]), scopeRevision: 3 }
const draft = { text: '读取失败的网页怎么办？', files: [] }
test('建会话锁定范围，首问只允许目标页取一次，发送时不带客户端选库与来源', () => {
  const store = useConversationStore.getState()
  store.startConversation({ id: 'chat-a', ...selected }, draft)
  assert.equal(store.takeFirstMessage('chat-b'), undefined)
  const first = store.takeFirstMessage('chat-a')
  assert.equal(store.takeFirstMessage('chat-a'), undefined)
  const { parts, body } = prepareTurn({ ...first.message, citations: ['K8'] }, first.scope, true)
  assert.deepEqual(parts, [{ type: 'text', text: draft.text }])
  assert.deepEqual(body, { scopeRevision: 3, userTools: { enableWebSearch: false } })
  store.resetConversationState()
})

test('两次建会话先后返回，目标页仍能分别取回自己的首问，删除后不再发送', () => {
  const store = useConversationStore.getState()
  store.startConversation({ id: 'first', ...selected }, draft)
  store.startConversation({ id: 'second', ...ordinaryScope }, { ...draft, text: '第二个问题' })
  assert.equal(store.takeFirstMessage('first').message.text, draft.text)
  assert.equal(store.takeFirstMessage('first'), undefined)
  store.removeConversation('second')
  assert.equal(store.takeFirstMessage('second'), undefined)
  store.resetConversationState()
})

test('知识库禁止附件并暂停联网，清空范围后恢复普通聊天的搜索偏好', () => {
  const attachment = { type: 'file', url: 'data:text/plain;base64,eA==', mediaType: 'text/plain' }
  const withFile = { ...draft, files: [attachment] }
  assert.throws(() => prepareTurn(withFile, selected, true), /移除附件/)
  assert.throws(() => prepareTurn(draft, { ...selected, needsReselection: true }, false), /重新选择/)
  assert.equal(prepareTurn({ ...draft, publicQuery: '不应发送' }, selected, true).body.publicQuery, undefined)
  const ordinary = chooseBases(selected, [])
  assert.equal(ordinary.knowledgeMode, 'off')
  assert.equal(ordinary.scopeRevision, 3)
  const { parts, body } = prepareTurn({ ...withFile, publicQuery: '不应发送' }, ordinary, true)
  assert.deepEqual(parts[0], attachment)
  assert.equal(body.userTools.enableWebSearch, true)
  assert.equal(body.publicQuery, undefined)
  assert.equal(chooseBases(ordinary, selected.bases).knowledgeMode, 'strict')
})

test('删除选库后禁止继续发送，清空选库请求保留当前范围版本', () => {
  const missing = { ...selected, needsReselection: true }
  assert.throws(() => prepareTurn(draft, missing, true), /已删除/)
  const cleared = chooseBases(missing, [])
  assert.equal(cleared.knowledgeMode, 'off')
  assert.deepEqual(cleared.baseIds, [])
  assert.equal(cleared.scopeRevision, missing.scopeRevision)
})

test('首页提交前指出错误文件并保留原稿，聊天请求拒收未直传的本地附件', () => {
  const file = {
    type: 'file',
    filename: '手册.pdf',
    mediaType: 'application/pdf',
    url: 'blob:preview',
    localFile: new File(['x'], '手册.pdf', { type: 'application/pdf' })
  }
  const unsupported = {
    ...file,
    filename: '合同.docx',
    mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  }
  const oversized = {
    ...file,
    filename: '大文件.pdf',
    localFile: new File([new Uint8Array(5 * 1024 * 1024 + 1)], '大文件.pdf', { type: file.mediaType })
  }
  const valid = Array(20).fill(file)
  for (const [files, issue] of [
    [valid, undefined],
    [[...valid, file], /最多添加 20/],
    [[file, unsupported], /合同.docx.*类型/],
    [[oversized], /大文件.pdf.*5 MB/],
    [[{ ...file, localFile: undefined }], /手册.pdf.*无法读取/]
  ]) {
    const question = Object.freeze({ files: Object.freeze(files), text: '' })
    const error = draftError(question)
    if (issue) assert.match(error, issue)
    else assert.equal(error, undefined)
    const { parts } = prepareTurn(question, ordinaryScope, false)
    const result = ChatRequestSchema.shape.message.safeParse({ id: 'u', role: 'user', parts })
    assert.equal(result.success, false)
  }
})

test('聊天按类型限制单个文件大小，选择、签名和提交引用的边界一致', () => {
  const digest = 'a'.repeat(64)
  for (const [mediaType, limit] of [
    ['image/png', 1],
    ['image/jpeg', 1],
    ['image/gif', 1],
    ['image/webp', 1],
    ['image/avif', 1],
    ['text/plain', 1],
    ['text/csv', 1],
    ['text/markdown', 1],
    ['application/json', 1],
    ['application/pdf', 5],
    ['audio/wav', 10],
    ['audio/mpeg', 10],
    ['audio/ogg', 10],
    ['audio/mp4', 10],
    ['video/mp4', 10],
    ['video/webm', 10],
    ['text/html', 0]
  ]) {
    const bytes = limit * 1024 * 1024
    assert.equal(attachmentLimit(mediaType), bytes)
    for (const size of [0, bytes, bytes + 1]) {
      const accepted = size > 0 && size <= bytes
      assert.equal(attachmentError(mediaType, size) === undefined, accepted)
      const files = [{ size, mediaType, digest }]
      assert.equal(uploadInput.safeParse({ id: 'chat', turnId: 'u', files }).success, accepted)
      const url = `/api/chat/attachments?message=u&file=${Date.now()}-19-${size}-${digest}`
      const message = { id: 'u', role: 'user', parts: [{ type: 'file', url, mediaType }] }
      assert.equal(ChatRequestSchema.shape.message.safeParse(message).success, accepted)
    }
  }
})

test('20 个附件和提问可同时提交，超出数量或序号非法均拒绝', () => {
  const files = Array.from({ length: 20 }, (_, index) => ({
    type: 'file',
    mediaType: 'image/png',
    url: `/api/chat/attachments?message=u&file=${Date.now()}-${index}-1-${'a'.repeat(64)}`
  }))
  const valid = (parts) => ChatRequestSchema.shape.message.safeParse({ id: 'u', role: 'user', parts }).success
  assert.ok(valid([...files, { type: 'text', text: '看图' }]))
  assert.ok(!valid([...files, files[0]]))
  assert.ok(!valid([{ ...files[19], url: files[19].url.replace('-19-', '-20-') }]))
})

test('仅未支持取消的普通聊天允许本地停止，写入失败应提示重试，早停也标记未完成', () => {
  const requests = latestRequest()
  const sending = requests.start()
  const stopping = requests.capture()
  assert.equal(cancelResult({ code: 501 }, true), 'local')
  assert.throws(() => cancelResult({ code: 501 }, false), /重试/)
  assert.throws(() => cancelResult({ code: 503 }, true), /重试/)
  assert.equal(sending(), true)
  requests.start()
  assert.equal(stopping(), false)
  for (const status of ['cancelled', 'completed', 'failed']) {
    assert.equal(cancelResult({ code: 0, data: { status } }, true), status)
  }
  const question = { id: 'early', role: 'user', parts: [] }
  const [stopped] = interruptedTurn([question], 'early', 'cancelled')
  assert.equal(stopped.metadata.turnStatus, 'cancelled')
  const partial = { id: 'a', role: 'assistant', parts: [{ type: 'text', text: '回答中' }] }
  const local = interruptedTurn([question, partial], 'early', 'local').at(-1)
  assert.equal(local.metadata.turnStatus, 'local')
  assert.equal(local.metadata.answerStatus, undefined)
  assert.equal(local.parts[0].text, '回答中')
  assert.equal(interruptedTurn([question], 'other', 'cancelled')[0], question)
})

test('重进正在生成的会话，只轮询当前轮次，到达终态重新加载一次', async (t) => {
  const now = Date.UTC(2026, 11, 27)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const row = { id: 'turn', role: 'user', createdAt: new Date(now - 30_000), parts: '[]' }
  const replay = (turnStatus) => replayMessages([{ ...row, metadata: JSON.stringify({ turnId: row.id, turnStatus }) }])
  const pending = waitingTurn(replay('processing'))
  assert.deepEqual(pending, { turnId: 'turn', deadline: now + 270_000 })
  const responses = [
    { code: 503 },
    { code: 0, data: { status: 'processing' } },
    { code: 0, data: { status: 'completed' } }
  ]
  const events = []
  watchRecordedTurn(
    pending.deadline,
    async () => responses.shift(),
    (result) => events.push(result)
  )
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(events, [])
    t.mock.timers.tick(2000)
    await new Promise((resolve) => setImmediate(resolve))
  }
  t.mock.timers.tick(300_000)
  assert.deepEqual(events, ['reload'])
  for (const status of ['cancelled', 'failed', 'completed']) {
    const history = replay(status)
    assert.equal(waitingTurn(history), undefined)
    assert.equal(history[0].metadata.turnStatus, status)
  }
  assert.equal(replay('processing')[0].metadata.turnStatus, 'timeout')
})

test('轮询超时可结束等待，离开页面后忽略迟到结果，不并发重复请求', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 27) })
  for (const unmount of [true, false]) {
    let resolve
    let count = 0
    const events = []
    const dispose = watchRecordedTurn(
      Date.now() + 9000,
      () => {
        count++
        return new Promise((finish) => {
          resolve = finish
        })
      },
      (result) => events.push(result)
    )
    t.mock.timers.tick(6000)
    assert.equal(count, 1)
    if (unmount) dispose()
    t.mock.timers.tick(4000)
    resolve({ code: 0, data: { status: 'failed' } })
    await new Promise((finish) => setImmediate(finish))
    assert.deepEqual(events, unmount ? [] : ['timeout'])
  }
})

test('切换会话或 409 后，过期详情不能覆盖新结果，刷新范围不改原草稿', () => {
  const requests = latestRequest()
  const old = requests.start()
  const current = requests.start()
  assert.equal(old(), false)
  assert.equal(current(), true)
  assert.equal(isScopeConflict({ statusCode: 409 }), true)
  assert.equal(isScopeConflict({ statusCode: 503 }), false)
  assert.equal(restoreDraft('原问题', '已输入的下一句'), '原问题\n已输入的下一句')
  const refreshed = requests.start()
  assert.equal(current(), false)
  assert.equal(refreshed(), true)
  requests.invalidate()
  assert.equal(refreshed(), false)
})

test('回放保留消息与出处版本，只为已核对编号建立原文链接', () => {
  const citations = [{ order: 1, ref: 'K2', documentId: 'd', versionId: 'v1', chunkId: 'c' }]
  const text = '依据〔1〕，重复〔1〕。未知〔8〕。代码 `〔1〕`'
  const [answer, old] = replayMessages([
    {
      id: 'a',
      role: 'assistant',
      parts: JSON.stringify([{ type: 'text', text }]),
      metadata: JSON.stringify({ answerStatus: 'answered', citations })
    },
    { id: 'b', role: 'user', parts: '[]', metadata: null }
  ])
  assert.deepEqual(answer.metadata.citations, citations)
  assert.deepEqual(old.metadata, {})
  assert.equal(
    linkCitations(answer.parts[0].text, citations),
    '依据[〔1〕](#source-K2)，重复[〔1〕](#source-K2)。未知〔8〕。代码 `〔1〕`'
  )
  assert.equal(linkCitations(text, []), text)
})

test('结束状态展示成功或失败原因', () => {
  assert.equal(documentProgress({ status: 'ready' }, { live: false, refreshing: false }).text, '可用')
  assert.equal(
    documentProgress({ status: 'failed', error: '服务不可用' }, { live: false, refreshing: false }).text,
    '服务不可用'
  )
})

test('实际聊天发送入口只发送本轮用户消息与范围版本，识别 HTTP 409', async () => {
  const confirmed = prepareTurn(draft, selected, true)
  const requests = []
  const transport = createChatTransport(async (url, init) => {
    assert.equal(url, '/api/chat')
    requests.push(JSON.parse(init.body))
    return new Response('会话范围已更新，请确认后重发', { status: 409 })
  })
  const messages = [
    { id: 'a', role: 'assistant', parts: [{ type: 'text', text: '旧回答' }] },
    { id: 'u', role: 'user', parts: confirmed.parts, metadata: { citations: ['K2'] } }
  ]
  await assert.rejects(
    transport.sendMessages({ chatId: 'chat', messages, body: confirmed.body, trigger: 'submit-message' }),
    isScopeConflict
  )
  assert.equal(requests[0].userTools.enableWebSearch, false)
  assert.equal(requests[0].scopeRevision, 3)
  assert.equal(requests[0].messages, undefined)
  assert.deepEqual(requests[0].message, { id: 'u', role: 'user', parts: confirmed.parts })
})

test('停止或保存失败时保留部分文字，移除未落库的出处，迟到取消不得影响其他轮次', () => {
  const response = {
    id: 'a',
    role: 'assistant',
    parts: [{ type: 'text', text: '生成了一半' }],
    metadata: {
      thinkingDurationMs: 4200,
      citations: [{ ref: 'K2' }],
      retrieval: { items: [] },
      webSources: [{ url: 'https://example.invalid' }]
    }
  }
  const messages = [{ id: 't', role: 'user', parts: [] }, response]
  for (const status of ['cancelled', 'failed']) {
    const interrupted = interruptedTurn(messages, 't', status)
    assert.equal(interrupted.at(-1).parts[0].text, '生成了一半')
    assert.equal(interrupted.at(-1).metadata.answerStatus, status)
    assert.equal(interrupted.at(-1).metadata.thinkingDurationMs, 4200)
    assert.deepEqual(interrupted.at(-1).metadata.citations, [])
    assert.equal(interrupted.at(-1).metadata.retrieval, undefined)
    assert.equal(interrupted.at(-1).metadata.webSources, undefined)
  }
  assert.equal(interruptedTurn(messages, 'other', 'cancelled'), messages)
})

test('混合模式首问只发单独确认的公开词，下一轮可跳过，普通搜索偏好不触发工具', async () => {
  const mixed = { ...selected, knowledgeMode: 'mixed' }
  const store = useConversationStore.getState()
  store.startConversation({ id: 'mixed-chat', ...mixed }, { ...draft, publicQuery: ' 公开资料 ' })
  const first = store.takeFirstMessage('mixed-chat')
  assert.equal(store.takeFirstMessage('mixed-chat'), undefined)
  assert.equal(chooseBases(mixed, [...mixed.bases, { id: 'B', name: '另一份资料' }]).knowledgeMode, 'mixed')
  assert.throws(() => prepareTurn({ ...draft, files: [{}] }, mixed, true), /移除附件/)
  const sent = []
  const transport = createChatTransport(async (_url, init) => {
    sent.push(JSON.parse(init.body))
    return new Response('会话范围已更新，请确认后重发', { status: 409 })
  })
  for (const message of [first.message, draft, { ...draft, publicQuery: '  ' }]) {
    const { parts, body } = prepareTurn(message, first.scope, true)
    await assert.rejects(
      transport.sendMessages({
        chatId: 'mixed-chat',
        trigger: 'submit-message',
        body,
        messages: [
          {
            id: 'a',
            role: 'assistant',
            parts: [{ type: 'text', text: '私有材料' }],
            metadata: { retrieval: { items: [] } }
          },
          { id: 'b', role: 'user', parts }
        ]
      }),
      isScopeConflict
    )
  }
  assert.deepEqual(
    sent.map((turn) => turn.publicQuery),
    ['公开资料', undefined, undefined]
  )
  for (const turn of sent) {
    assert.deepEqual(turn.userTools, { enableWebSearch: false })
    assert.deepEqual(turn.message.parts, [{ type: 'text', text: draft.text }])
    assert.equal(turn.messages, undefined)
  }
  store.resetConversationState()
})

test('历史消息使用本轮检索排序、用量和网页序号，原文按消息与候选或引用各自读取', async () => {
  const pdf = { name: '课程.pdf', headingPath: '', page: 4, chunkId: 'chunk-1', versionId: 'v1' }
  const docx = { name: '课程.docx', headingPath: '第一课', paragraph: 8, chunkId: 'chunk-2', versionId: 'v2' }
  assert.equal(documentLocation(pdf), '第 4 页')
  assert.equal(documentLocation(docx), '第一课 · 第 8 段')
  const metadata = {
    answerStatus: 'answered',
    knowledgeMode: 'mixed',
    citations: [{ ...docx, order: 1, ref: 'K2' }],
    retrieval: {
      items: [
        { ...pdf, selected: false, reason: '超出上下文预算' },
        { ...docx, selected: true }
      ],
      estimatedTokens: 250,
      elapsedMs: 12
    },
    webSources: [{ url: 'javascript:alert(1)' }, { url: 'https://example.invalid', title: '公开材料' }],
    usageDetails: {
      system: 100,
      tools: 0,
      question: 5,
      history: 100,
      summary: 30,
      web: 200,
      documents: 220,
      inputTokens: 670,
      outputTokens: 44
    }
  }
  const [saved] = replayMessages([{ id: 'answer', role: 'assistant', parts: '[]', metadata: JSON.stringify(metadata) }])
  assert.deepEqual(saved.metadata, metadata)
  const web = webSourcesForTurn(saved.metadata.webSources)
  assert.deepEqual(web, [{ ...metadata.webSources[1], order: 2 }])
  assert.deepEqual(webSourcesForTurn(web), web)
  assert.equal(
    linkCitations('〔1〕〔网1〕〔网2〕', saved.metadata.citations, web),
    '[〔1〕](#source-K2)〔网1〕[〔网2〕](#web-source-2)'
  )
  const requests = []
  const request = async (url, options) => {
    requests.push(url)
    assert.equal(options.cache, 'no-store')
    if (url.includes('candidates')) return new Response(null, { status: 410 })
    return Response.json({ code: 0, data: { ...docx, text: '曾经的段落', outdated: true } })
  }
  assert.equal((await readExcerpt('candidates', saved.id, pdf.chunkId, request)).msg, '来源不可用')
  assert.equal((await readExcerpt('citations', saved.id, saved.metadata.citations[0].ref, request)).data.outdated, true)
  assert.deepEqual(requests, ['/api/knowledge/candidates/answer/chunk-1', '/api/knowledge/citations/answer/K2'])
})

test('直传只把原件交给签名地址，失败不确认，重试沿用同一编号，重复请求不再次上传', async () => {
  const file = new File(['员工手册'], '员工手册.txt')
  const target = { baseId: 'A', requestId: 'retry', documentId: 'd', name: file.name }
  const headers = { 'Content-Type': 'application/octet-stream', 'x-amz-checksum-sha256': 'checksum' }
  const ticket = {
    documentId: 'd',
    versionId: 'v',
    status: 'uploading',
    url: 'https://storage.invalid/staging',
    headers
  }
  let uploaded = false
  const stages = []
  const calls = []
  const request = async (url, init) => {
    calls.push(url)
    if (url === '/api/knowledge/uploads') {
      assert.equal(init.method, 'POST')
      const { digest, ...data } = JSON.parse(init.body)
      assert.match(digest, /^[a-f0-9]{64}$/)
      assert.deepEqual(data, { ...target, size: file.size, preparation: 'worker' })
      return Response.json({
        code: 0,
        data: uploaded ? { versionId: 'v', status: 'ready', unchanged: true } : ticket
      })
    }
    if (url === ticket.url) {
      assert.equal(init.method, 'PUT')
      assert.equal(init.body, file)
      assert.equal(init.credentials, 'omit')
      assert.deepEqual(init.headers, headers)
      return new Response(null, { status: calls.length === 2 ? 403 : 200 })
    }
    if (url.endsWith('/process')) {
      assert.deepEqual(JSON.parse(init.body), { offset: 0 })
      return Response.json({ code: 0, data: { id: 'v', status: 'ready', totalChunks: 1, completedChunks: 1 } })
    }
    assert.equal(url, '/api/knowledge/uploads/v/complete')
    const plan = JSON.parse(await init.body.text())
    assert.equal(plan.spans.length, 1)
    assert.equal(plan.sections, undefined)
    uploaded = true
    return Response.json({ code: 0, data: { versionId: 'v', status: 'pending', totalChunks: 1 } })
  }
  const upload = () => importFile({ target, file, mode: 'browser' }, (stage) => stages.push(stage), request)
  await assert.rejects(upload(), /上传失败/)
  assert.equal(uploaded, false)
  assert.equal((await upload()).status, 'ready')
  assert.equal((await upload()).unchanged, true)
  assert.equal(calls.length, 7)
  assert.equal(stages.filter(({ stage }) => stage === 'submit').length, 1)
})

test('过大或空文件不申请上传，空白文本在本地拦截', async () => {
  const upload = (file) =>
    importFile(
      { file, target: { name: file.name, requestId: 'a', baseId: 'A' }, mode: 'browser' },
      () => {},
      assert.fail
    )
  await assert.rejects(upload(new File([], '手册.pdf')), /文件为空/)
  await assert.rejects(upload({ size: 209715201, name: '手册.pdf' }), /200 MiB/)
  await assert.rejects(upload(new File(['   '], '手册.txt')), /内容为空/)
})

test('最后一批结束后等待详情刷新，不把旧进度当成中断', () => {
  const stale = { status: 'indexing', totalChunks: 24, completedChunks: 16 }
  assert.deepEqual(documentProgress(stale, { live: false, refreshing: true }), {
    text: '正在更新文档状态',
    inactive: false
  })
  assert.deepEqual(documentProgress(stale, { live: false, refreshing: false }), {
    text: '本页没有正在执行的导入，可重新上传',
    inactive: true
  })
  assert.match(documentProgress(stale, { live: true, refreshing: true }).text, /16 \/ 24/)
})

test('解析和向量化阶段展示实际进度', () => {
  const task = { id: 'document', status: 'pending', totalChunks: 0 }
  assert.match(documentProgress(task, { live: true, refreshing: false }).text, /解析/)
  const indexing = { ...task, status: 'indexing', totalChunks: 24, completedChunks: 8 }
  assert.match(documentProgress(indexing, { live: true, refreshing: false }).text, /8 \/ 24/)
})

test('聊天附件中断、取消或选库冲突均不提交聊天，重试前保留原始文件', async () => {
  const file = new File(['x'], '说明.txt', { type: 'text/plain' })
  const part = { type: 'file', filename: file.name, mediaType: file.type, url: 'blob:sample', localFile: file }
  const message = { id: 'send', role: 'user', parts: [part] }
  for (const failure of ['cancel', 'upload', 'conflict']) {
    const controller = new AbortController()
    const calls = []
    const stages = []
    const transport = createChatTransport(
      async (url, init) => {
        calls.push(url)
        assert.equal(init.signal, controller.signal)
        if (url === '/api/chat/attachments') {
          if (failure === 'conflict') return new Response(null, { status: 409 })
          const [{ digest }] = JSON.parse(init.body).files
          return Response.json([
            {
              url: 'https://storage.invalid/file',
              reference: `/api/chat/attachments?message=send&file=${Date.now()}-0-1-${digest}`
            }
          ])
        }
        assert.equal(init.body, file)
        if (failure === 'cancel') controller.abort()
        return new Response(null, { status: failure === 'cancel' ? 200 : 403 })
      },
      (active) => stages.push(active)
    )
    const result = transport.sendMessages({
      chatId: 'chat',
      messages: [message],
      trigger: 'submit-message',
      abortSignal: controller.signal
    })
    if (failure === 'conflict') await assert.rejects(result, isScopeConflict)
    else if (failure === 'cancel') await assert.rejects(result, { name: 'AbortError' })
    else await assert.rejects(result, /上传失败/)
    assert.equal(calls.length, failure === 'conflict' ? 1 : 2)
    assert.ok(!calls.includes('/api/chat'))
    assert.deepEqual(stages, [true, false])
    assert.equal(message.parts[0].localFile, file)
    assert.equal(message.parts[0].url, 'blob:sample')
  }
})

test('附件上传中途切换账号，不在新账号下继续提交旧问题', async () => {
  const store = useConversationStore.getState()
  store.resetConversationState('A')
  const file = new File(['x'], '说明.txt', { type: 'text/plain' })
  const part = { type: 'file', filename: file.name, mediaType: file.type, url: 'blob:sample', localFile: file }
  const calls = []
  const transport = createChatTransport(async (url, init) => {
    calls.push(url)
    if (url === '/api/chat/attachments') {
      const [{ digest }] = JSON.parse(init.body).files
      return Response.json([
        {
          url: 'https://storage.invalid/file',
          reference: `/api/chat/attachments?message=turn&file=${Date.now()}-0-1-${digest}`
        }
      ])
    }
    store.resetConversationState('B')
    return new Response(null, { status: init.method === 'PUT' ? 200 : 403 })
  })
  await assert.rejects(
    transport.sendMessages({
      chatId: 'chat',
      trigger: 'submit-message',
      messages: [{ id: 'turn', role: 'user', parts: [part] }]
    })
  )
  assert.deepEqual(calls, ['/api/chat/attachments', 'https://storage.invalid/file'])
  store.resetConversationState()
})

test('未发送草稿按会话和轮次恢复，不能让离页后到达的错误串入新账号', () => {
  useConversationStore.setState({ accountId: 'A' })
  const store = useConversationStore.getState()
  store.keepFailedDraft('A', 'chat', 'q1', draft)
  store.keepFailedDraft('A', 'chat', 'q1', draft)
  const file = new File(['编号 417'], '说明.txt', { type: 'text/plain' })
  const failed = { ...draft, files: [{ type: 'file', filename: file.name, mediaType: file.type, localFile: file }] }
  useInputStore.getState().setInputText('chat', '下一句')
  store.keepFailedDraft('A', 'chat', 'q2', failed)
  store.dismissFailedDraft('chat', 'q1')
  store.setCurrentConversation({ id: 'other' })
  store.setCurrentConversation({ id: 'chat' })
  const [entry] = useConversationStore.getState().failedDrafts.chat
  assert.equal(entry.turnId, 'q2')
  assert.equal(entry.draft.files[0].localFile, file)
  assert.equal(useInputStore.getState().drafts.chat, '下一句')
  assert.equal(restoreDraft(entry.draft.text, useInputStore.getState().drafts.chat), '读取失败的网页怎么办？\n下一句')
  useInputStore.getState().setInputText('chat', '')
  store.resetConversationState()
  store.keepFailedDraft('A', 'chat', 'q3', draft)
  assert.deepEqual(useConversationStore.getState().failedDrafts, {})
  store.resetConversationState('B')
  store.keepFailedDraft('A', 'chat', 'q3', draft)
  assert.deepEqual(useConversationStore.getState().failedDrafts, {})
  store.resetConversationState()
})

test('首页草稿记录本轮选库和混合模式，清空后不带到新对话', () => {
  const store = useInputStore.getState()
  const mixed = { ...selected, knowledgeMode: 'mixed' }
  store.setInputText('new:', draft.text, mixed)
  assert.deepEqual(useInputStore.getState().draftScopes['new:'], mixed)
  store.setInputText('new:', '')
  assert.equal(useInputStore.getState().draftScopes['new:'], undefined)
})

test('新会话锁定首次模型和推理强度，上传超过五分钟只续签剩余文件', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const files = Array.from({ length: 3 }, (_, i) => {
    const file = new File(['x'], i + '.txt', { type: 'text/plain' })
    return { type: 'file', mediaType: file.type, filename: file.name, localFile: file, url: 'blob:test' }
  })
  const store = useConversationStore.getState()
  store.startConversation(
    { id: 'slow', ...ordinaryScope },
    { ...draft, files, model: 'original', reasoningEffort: 'high' }
  )
  const input = useInputStore.getState()
  t.after(() => input.resetInputState())
  const first = store.takeFirstMessage('slow')
  const { parts, body } = prepareTurn(first.message, first.scope, false)
  const batches = [],
    uploaded = []
  let submitted
  const transport = createChatTransport(async (url, init) => {
    if (url === '/api/chat/attachments') {
      const request = JSON.parse(init.body)
      batches.push(request.files.map((f) => f.filename))
      return Response.json(
        request.files.map(({ filename, digest }, i) => ({
          url: filename,
          expiresAt: new Date(now + 300000).toISOString(),
          reference: `/api/chat/attachments?message=slow-turn&file=${now}-${i}-1-${digest}`
        }))
      )
    }
    if (init.method === 'PUT') {
      uploaded.push(url)
      input.setSelectedModel('switched')
      input.setReasoningEffort('low')
      now += 160000
      return new Response()
    }
    submitted = JSON.parse(init.body)
    return new Response('模拟拦截', { status: 503 })
  })
  await assert.rejects(
    transport.sendMessages({
      chatId: 'slow',
      messages: [{ id: 'slow-turn', role: 'user', parts }],
      body,
      trigger: 'submit-message'
    }),
    /模拟拦截/
  )
  assert.deepEqual(batches, [['0.txt', '1.txt', '2.txt'], ['2.txt']])
  assert.deepEqual(uploaded, ['0.txt', '1.txt', '2.txt'])
  assert.equal(submitted.model, 'original')
  assert.equal(submitted.reasoningEffort, 'high')
  assert.deepEqual(
    submitted.message.parts.slice(0, 3).map((p) => p.filename),
    uploaded
  )
  store.resetConversationState()
})
