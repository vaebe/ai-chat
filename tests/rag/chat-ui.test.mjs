import './paths.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { linkCitations, webSourcesForTurn } = await import('@/app/ai/knowledge/citation-text')
const { latestRequest } = await import('@/app/ai/hooks/latest-request')
const { useInputStore } = await import('@/app/ai/store/input-store')
const { useConversationStore } = await import('@/app/ai/store/conversation-store')
const { attachmentError, attachmentLimit, attachmentReference, draftError, uploadInput } =
  await import('@/app/ai/message-parts')
const { ChatRequestSchema } = await import('@/app/api/chat/request')
const { documentLocation } = await import('@/app/ai/knowledge/excerpts')
const { documentProgress } = await import('@/app/ai/knowledge/[baseId]/document-progress')
const { pageNumbers } = await import('@/components/page-numbers')
const { quotaLabel } = await import('@/app/ai/config/quota')
const { toClientMessage } = await import('@/app/api/chat/client-messages')

const {
  canStopLocally,
  retryTurnStatus,
  waitingTurn,
  shouldTitleAfterReload,
  chooseBase,
  prepareScopeUpdate,
  interruptedTurn,
  restoreDraft,
  isScopeConflict,
  prepareTurn,
  replayMessages
} = await import('@/app/ai/context/chat-state')
const { ApiError } = await import('@/lib/request')

const { emptyScope } = await import('@/app/ai/knowledge/types')
const ordinaryScope = emptyScope()
const selected = { ...chooseBase(ordinaryScope, { id: 'A', name: '开发资料' }), scopeRevision: 3 }
const draft = {
  text: '读取失败的网页怎么办？',
  files: [],
  model: 'openai/gpt-5.4',
  reasoningEffort: 'low',
  webSearchEnabled: true
}
test('建会话锁定范围，首问只允许目标页取一次，发送时不带客户端选库与来源', () => {
  const store = useConversationStore.getState()
  store.startConversation({ id: 'chat-a', ...selected }, draft)
  assert.equal(store.takeFirstMessage('chat-b'), undefined)
  const first = store.takeFirstMessage('chat-a')
  assert.equal(store.takeFirstMessage('chat-a'), undefined)
  const { parts, body } = prepareTurn({ ...first.message, citations: ['K8'] }, first.scope)
  assert.deepEqual(parts, [{ type: 'text', text: draft.text }])
  assert.deepEqual(body, {
    model: draft.model,
    reasoningEffort: 'low',
    scopeRevision: 3,
    userTools: { enableWebSearch: true }
  })
  store.resetConversationState()
})

test('首问沿用提交时的模型、思考强度和联网设置，切换账号后不再领取旧消息', () => {
  const store = useConversationStore.getState()
  store.resetConversationState('A')
  const settings = { model: 'openai/gpt-5.4', reasoningEffort: 'high', webSearchEnabled: true }
  store.startConversation({ id: 'question', ...ordinaryScope }, { ...draft, ...settings })
  const first = store.takeFirstMessage('question')
  assert.deepEqual(prepareTurn(first.message, first.scope).body, {
    model: settings.model,
    reasoningEffort: 'high',
    scopeRevision: 0,
    userTools: { enableWebSearch: true }
  })
  store.startConversation({ id: 'another', ...ordinaryScope }, { ...draft, ...settings })
  store.resetConversationState('B')
  assert.equal(store.takeFirstMessage('another'), undefined)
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

test('换库替换原选择，取消或改选保留版本和独立的联网偏好', () => {
  const next = chooseBase(selected, { id: 'B', name: '另一份资料' })
  assert.deepEqual(next, { baseId: 'B', baseName: '另一份资料', scopeRevision: 3, needsReselection: false })
  const cleared = chooseBase(next, null)
  assert.deepEqual(cleared, { ...ordinaryScope, scopeRevision: 3 })
  for (const scope of [selected, next, cleared]) {
    for (const webSearchEnabled of [true, false]) {
      const { body } = prepareTurn({ ...draft, webSearchEnabled }, scope)
      assert.deepEqual(body, {
        model: draft.model,
        reasoningEffort: draft.reasoningEffort,
        scopeRevision: 3,
        userTools: { enableWebSearch: webSearchEnabled }
      })
    }
  }
})

test('重复确认原库或未选库时跳过保存，换库和取消仍提交当前版本', () => {
  assert.equal(prepareScopeUpdate(selected, 'A'), null)
  assert.equal(prepareScopeUpdate(ordinaryScope, null), null)
  assert.deepEqual(prepareScopeUpdate(ordinaryScope, 'A'), { baseId: 'A', expectedRevision: 0 })
  assert.deepEqual(prepareScopeUpdate(selected, 'B'), { baseId: 'B', expectedRevision: 3 })
  assert.deepEqual(prepareScopeUpdate(selected, null), { baseId: null, expectedRevision: 3 })
})

test('删除选库后禁止继续发送，清空选库请求保留当前范围版本', () => {
  const missing = { ...ordinaryScope, scopeRevision: 4, needsReselection: true }
  assert.throws(() => prepareTurn(draft, missing), /已删除/)
  assert.deepEqual(chooseBase(missing, null), { ...ordinaryScope, scopeRevision: 4 })
  assert.deepEqual(prepareScopeUpdate(missing, null), { baseId: null, expectedRevision: 4 })
})

test('选库前后都能只发文件、带图提问和发长文，原文和附件保持不变', () => {
  const image = new File(['图'], '图.png', { type: 'image/png' })
  const file = { type: 'file', mediaType: image.type, filename: image.name, url: 'blob:preview', localFile: image }
  const long = '文'.repeat(100000)
  for (const scope of [ordinaryScope, selected]) {
    for (const [text, files] of [
      ['', [file]],
      ['看图', [file]],
      [long, []]
    ]) {
      const question = { ...draft, text, files }
      assert.equal(draftError(question), undefined)
      const { parts, body } = prepareTurn(question, scope)
      assert.deepEqual(parts, text ? [...files, { type: 'text', text }] : files)
      assert.equal(body.scopeRevision, scope.scopeRevision)
    }
  }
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
    const { parts } = prepareTurn(question, ordinaryScope)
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

test('回放和发送都不再接受超过当前最大文件大小的旧引用或内嵌内容', () => {
  const reference = (size) => `/api/chat/attachments?message=u&file=${Date.now()}-0-${size}-${'a'.repeat(64)}`
  assert.equal(attachmentReference(reference(10485760)).size, 10485760)
  assert.equal(attachmentReference(reference(10485761)), undefined)
  assert.equal(attachmentReference('data:image/png;base64,AA=='), undefined)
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
  const unsupported = new ApiError('不支持停止', -1, 501)
  assert.equal(canStopLocally(unsupported, ordinaryScope, true), true)
  assert.equal(canStopLocally(unsupported, selected, true), false)
  assert.equal(canStopLocally(unsupported, ordinaryScope, false), false)
  assert.equal(canStopLocally(new ApiError('暂不可用', 501, 503), ordinaryScope, true), false)
  assert.equal(sending(), true)
  requests.start()
  assert.equal(stopping(), false)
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

test('刷新后只等待原轮次，期限从创建时算起，只有断网或 503 可重试', () => {
  const started = Date.parse('2026-12-26T01:00:00Z')
  const record = {
    id: 'pending',
    role: 'user',
    createdAt: new Date(started).toISOString(),
    parts: [],
    metadata: { turnId: 'pending', turnStatus: 'processing' }
  }
  const expected = { turnId: 'pending', deadline: started + 300_000 }
  for (const elapsed of [1, 250_000, 299_999]) {
    assert.deepEqual(waitingTurn(replayMessages([record], started + elapsed)), expected)
  }
  const expired = replayMessages([record], expected.deadline)
  assert.equal(waitingTurn(expired), undefined)
  assert.equal(expired[0].metadata.turnStatus, 'timeout')
  for (const status of [0, 503]) assert.equal(retryTurnStatus(new ApiError('失败', -1, status)), true)
  for (const status of [400, 401, 404, 409, 500])
    assert.equal(retryTurnStatus(new ApiError('失败', 503, status)), false)
  assert.equal(retryTurnStatus(new Error('unknown')), false)
})

test('首次重开时首轮已完成，选库和未选库均只为仍用默认名的会话补取标题', () => {
  const first = {
    id: 'u',
    role: 'user',
    parts: [],
    metadata: { turnId: 'u', turnStatus: 'completed', baseId: 'A' }
  }
  assert.equal(shouldTitleAfterReload('New Chat', [], first), true)
  assert.equal(shouldTitleAfterReload('手动命名', [], first), false)
  assert.equal(shouldTitleAfterReload('New Chat', [first], first), false)
  const ordinary = { ...first, metadata: { ...first.metadata, baseId: null } }
  assert.equal(shouldTitleAfterReload('New Chat', [], ordinary), true)
  assert.equal(shouldTitleAfterReload('手动命名', [], ordinary), false)
  assert.equal(shouldTitleAfterReload('New Chat', [ordinary], ordinary), false)
  const pending = { ...first, metadata: { ...first.metadata, turnStatus: 'processing' } }
  assert.equal(shouldTitleAfterReload('New Chat', [], pending), false)
})

test('刷新等待中的首轮结束后补取标题，手动改名、重复加载和后续轮次跳过', () => {
  const first = {
    id: 'u',
    role: 'user',
    parts: [],
    metadata: { turnId: 'u', turnStatus: 'processing', deadline: 2000 }
  }
  const done = { ...first, metadata: { turnId: 'u', turnStatus: 'completed' } }
  assert.equal(shouldTitleAfterReload('New Chat', [first], done), true)
  assert.equal(shouldTitleAfterReload('手动命名', [first], done), false)
  assert.equal(shouldTitleAfterReload('New Chat', [first], first), false)
  assert.equal(shouldTitleAfterReload('New Chat', [done], done), false)
  assert.equal(
    shouldTitleAfterReload(
      'New Chat',
      [done, { ...first, id: 'v', metadata: { ...first.metadata, turnId: 'v' } }],
      done
    ),
    false
  )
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

test('回放保留原时间和本轮选库，去掉内部版本、请求摘要、推理和签名', () => {
  const createdAt = '2026-12-20T01:02:03.000Z'
  const answer = toClientMessage({
    id: 'a',
    role: 'assistant',
    createdAt: new Date(createdAt),
    userId: 'private',
    parts: JSON.stringify([
      { type: 'reasoning', text: '内部思考' },
      { type: 'data-thinking-summary', data: '公开摘要' },
      { type: 'source-url', sourceId: 'w', url: 'https://example.invalid' },
      {
        type: 'text',
        text: '答复',
        providerMetadata: { signature: 'secret' },
        citations: [{ source: { url: 'https://example.invalid' } }]
      }
    ]),
    metadata: JSON.stringify({
      baseId: 'A',
      scopeRevision: 1,
      turnId: 'u',
      turnStatus: 'completed',
      documentVersionIds: ['v1', 'v2'],
      requestDigest: 'private'
    })
  })
  assert.deepEqual(answer, {
    id: 'a',
    role: 'assistant',
    createdAt,
    parts: [
      { type: 'data-thinking-summary', data: '公开摘要' },
      { type: 'text', text: '答复' }
    ],
    metadata: { baseId: 'A', scopeRevision: 1, turnId: 'u', turnStatus: 'completed' }
  })
})

test('回放保留消息与出处版本，只为已核对编号建立原文链接', () => {
  const citations = [{ order: 1, ref: 'K2', documentId: 'd', versionId: 'v1', chunkId: 'c' }]
  const text = '依据〔1〕，重复〔1〕。未知〔8〕。代码 `〔1〕`'
  const [answer, old] = replayMessages(
    [
      {
        id: 'a',
        role: 'assistant',
        createdAt: new Date(0),
        parts: JSON.stringify([{ type: 'text', text }]),
        metadata: JSON.stringify({ answerStatus: 'answered', citations })
      },
      { id: 'b', role: 'user', createdAt: new Date(0), parts: '[]', metadata: null }
    ].map(toClientMessage)
  )
  assert.deepEqual(answer.metadata.citations, citations)
  assert.deepEqual(old.metadata, {})
  assert.equal(
    linkCitations(answer.parts[0].text, citations),
    '依据[〔1〕](#source-K2)，重复[〔1〕](#source-K2)。未知〔8〕。代码 `〔1〕`'
  )
  assert.equal(linkCitations(text, []), text)
})

test('最终正文与保存后的段落和网页编号一致，未引用的候选只有定位和排序信息', async () => {
  const { citationStream } = await import('@/app/ai/knowledge/citation-text')
  const { citationIds, storedReport } = await import('@/app/api/knowledge/citations')
  const sixth = { ref: 'K6', documentId: 'd', versionId: 'v6', chunkId: 'c6', name: '手册', headingPath: '总则' }
  const other = {
    ...sixth,
    chunkId: 'c7',
    ref: undefined,
    selected: false,
    reason: '相关度较低',
    score: 0.3,
    keywordScore: 0
  }
  const web = [{ order: 7, url: 'https://example.org/7', title: '公开资料' }]
  const refs = citationStream({ knowledge: [sixth], web })
  const text = refs.write('正文[K6]与[W7]。', true)
  const saved = toClientMessage({
    id: 'assistant',
    role: 'assistant',
    createdAt: new Date(0),
    parts: JSON.stringify([{ type: 'text', text }]),
    metadata: JSON.stringify({
      turnStatus: 'completed',
      answerStatus: 'answered',
      baseId: 'A',
      documentVersionIds: ['v6'],
      citations: citationIds(refs.citations),
      webSources: refs.webSources,
      retrieval: storedReport({ elapsedMs: 50, estimatedTokens: 200, items: [other] })
    })
  })
  assert.deepEqual(saved.metadata.citations, [{ ref: 'K6', order: 1, chunkId: 'c6', versionId: 'v6', documentId: 'd' }])
  assert.deepEqual(saved.metadata.retrieval.items, [
    {
      documentId: 'd',
      versionId: 'v6',
      chunkId: 'c7',
      selected: false,
      reason: '相关度较低',
      score: 0.3,
      keywordScore: 0
    }
  ])
  assert.equal(saved.metadata.documentVersionIds, undefined)
  assert.equal(saved.parts[0].text, '正文〔1〕与〔网7〕。')
  const replay = linkCitations(
    saved.parts[0].text,
    saved.metadata.citations,
    webSourcesForTurn(saved.metadata.webSources)
  )
  assert.equal(replay, '正文[〔1〕](#source-K6)与[〔网7〕](#web-source-7)。')
  assert.equal(replay, linkCitations(text, refs.citations, refs.webSources))
})

test('云端识别失败覆盖列表中滞后的上传状态，重试后清除旧错误', () => {
  const version = { status: 'uploading', retryCloud: { name: '手册.pdf' } }
  const options = { live: false, refreshing: false }
  const task = { stage: 'cloud', endedAt: 1, error: '暂时不可用' }
  assert.equal(documentProgress(version, { ...options, task }).text, '云端识别失败 · 暂时不可用')
  assert.equal(documentProgress(version, { ...options, task: { stage: 'cloud' } }).text, '云端识别中')
  assert.match(documentProgress(version, options).text, /重新选择原文件/)
  assert.equal(documentProgress({ status: 'uploading' }, options).text, '等待完成上传')
})

test('结束状态展示成功或失败原因', () => {
  assert.equal(documentProgress({ status: 'ready' }, { live: false, refreshing: false }).text, '可用')
  assert.equal(
    documentProgress({ status: 'failed', error: '服务不可用' }, { live: false, refreshing: false }).text,
    '服务不可用'
  )
})

test('停止或保存失败时保留部分文字，移除未落库的出处，迟到取消不得影响其他轮次', () => {
  const summary = { type: 'data-thinking-summary', data: '公开摘要' }
  const response = {
    id: 'a',
    role: 'assistant',
    parts: [
      summary,
      { type: 'text', text: '工具调用前的说明' },
      { type: 'source-url', sourceId: 'w', url: 'https://example.invalid' },
      { type: 'tool-web_search', state: 'output-available', output: [{ url: 'https://example.invalid' }] },
      { type: 'step-start' },
      { type: 'text', text: '生成了', citations: [{ source: { url: 'https://example.invalid' } }] },
      { type: 'text', text: '一半' }
    ],
    metadata: {
      thinkingDurationMs: 4200,
      citations: [{ ref: 'K2' }],
      retrieval: { items: [] },
      webSources: [{ url: 'https://example.invalid' }]
    }
  }
  const messages = [{ id: 't', role: 'user', parts: [] }, response]
  for (const status of ['cancelled', 'failed', 'local']) {
    const interrupted = interruptedTurn(messages, 't', status)
    assert.deepEqual(interrupted.at(-1).parts, [
      summary,
      { type: 'text', text: '生成了' },
      { type: 'text', text: '一半' }
    ])
    const duringTool = { ...response, parts: response.parts.slice(0, 4) }
    assert.deepEqual(interruptedTurn([messages[0], duringTool], 't', status).at(-1).parts, [summary])
    assert.equal(interrupted.at(-1).metadata.answerStatus, status === 'local' ? undefined : status)
    assert.equal(interrupted.at(-1).metadata.thinkingDurationMs, 4200)
    assert.deepEqual(interrupted.at(-1).metadata.citations, [])
    assert.equal(interrupted.at(-1).metadata.retrieval, undefined)
    assert.equal(interrupted.at(-1).metadata.webSources, undefined)
  }
  assert.equal(interruptedTurn(messages, 'other', 'cancelled'), messages)
})

test('同轮检索明细和历史回放按每次查询显示标题与徽标，旧记录不推断零入选原因', async () => {
  const { retrievalStatus } = await import('@/app/ai/knowledge/retrieval-status')
  const parts = [
    { status: 'ready', count: 0, reason: 'no_match' },
    { status: 'ready', count: 0, reason: 'context_budget' },
    { status: 'ready', count: 0 },
    { status: 'ready', count: 2 },
    { status: 'rate_limited', count: 0 },
    { status: 'skipped', count: 0, reason: 'prior_rate_limit' },
    { status: 'failed', count: 0 },
    { status: 'clarification', count: 0 }
  ].map((output, id) => ({
    type: 'tool-search_knowledge',
    toolCallId: String(id),
    state: 'output-available',
    input: {},
    output
  }))
  const [saved] = replayMessages([
    toClientMessage({
      id: 'answer',
      role: 'assistant',
      createdAt: new Date(0),
      parts: JSON.stringify(parts),
      metadata: '{}'
    })
  ])
  for (const calls of [parts, saved.parts]) {
    assert.deepEqual(
      calls.map(({ state, output }) => retrievalStatus(state, output)),
      [
        { title: '本次检索未找到相关段落', badge: '无匹配' },
        { title: '找到相关段落，上下文空间不足，未选中片段', badge: '空间不足' },
        { title: '本次检索未选中片段', badge: '未选中' },
        { title: '知识库检索选中 2 段', badge: '已选中' },
        { title: '知识库检索限流（HTTP 429）', badge: '限流' },
        { title: '本轮此前已限流，本次检索已跳过', badge: '已跳过' },
        { title: '知识库检索失败', badge: '失败' },
        { title: '需要确认要比较的文档', badge: '待确认' }
      ]
    )
  }
  assert.equal(retrievalStatus('input-available').title, '正在检索知识库')
})

test('历史消息使用本轮检索排序、用量和网页序号', () => {
  const pdf = { name: '课程.pdf', headingPath: '', page: 4, chunkId: 'chunk-1', versionId: 'v1' }
  const docx = { name: '课程.docx', headingPath: '第一课', paragraph: 8, chunkId: 'chunk-2', versionId: 'v2' }
  assert.equal(documentLocation(pdf), '第 4 页')
  assert.equal(documentLocation(docx), '第一课 · 第 8 段')
  const metadata = {
    answerStatus: 'answered',
    baseId: 'A',
    citations: [{ ...docx, order: 1, ref: 'K2' }],
    retrieval: {
      items: [
        { ...pdf, selected: false, reason: '超出上下文预算' },
        { ...docx, selected: true }
      ],
      estimatedTokens: 250,
      elapsedMs: 12
    },
    webSources: [
      { url: 'javascript:alert(1)', order: 1 },
      { url: 'https://example.invalid', title: '公开材料', order: 2 }
    ],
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
  const [saved] = replayMessages([
    toClientMessage({
      id: 'answer',
      role: 'assistant',
      createdAt: new Date(0),
      parts: '[]',
      metadata: JSON.stringify(metadata)
    })
  ])
  assert.deepEqual(saved.metadata, metadata)
  const web = webSourcesForTurn(saved.metadata.webSources)
  assert.deepEqual(web, [{ ...metadata.webSources[1], order: 2 }])
  assert.deepEqual(webSourcesForTurn(web), web)
  assert.equal(
    linkCitations('〔1〕〔网1〕〔网2〕', saved.metadata.citations, web),
    '[〔1〕](#source-K2)〔网1〕[〔网2〕](#web-source-2)'
  )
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

test('恢复失败草稿保留附件与新输入，合并正文含换行最多十万字', () => {
  const file = new File(['附件内容'], '说明.txt', { type: 'text/plain' })
  const files = [{ type: 'file', mediaType: file.type, filename: file.name, localFile: file, url: 'blob:preview' }]
  const original = '文'.repeat(99998)
  const text = restoreDraft(original, '问')
  assert.equal(text, original + '\n问')
  for (const scope of [ordinaryScope, selected]) {
    const { parts } = prepareTurn({ ...draft, text, files }, scope)
    assert.deepEqual(parts, [...files, { type: 'text', text }])
  }
  assert.equal(restoreDraft(original, '再问'), undefined)
})

test('首页草稿记录本轮选库，清空后不带到新对话', () => {
  const store = useInputStore.getState()
  store.setInputText('new:', draft.text, selected)
  assert.deepEqual(useInputStore.getState().draftScopes['new:'], selected)
  store.setInputText('new:', '')
  assert.equal(useInputStore.getState().draftScopes['new:'], undefined)
})

test('预览页码保留首尾和相邻页，小页数完整显示，大文档控制在七格', () => {
  assert.deepEqual(pageNumbers(3, 3), [1, 2, 3])
  assert.deepEqual(pageNumbers(1, 12), [1, 2, 3, 4, 5, null, 12])
  assert.deepEqual(pageNumbers(60, 210), [1, null, 59, 60, 61, null, 210])
  assert.deepEqual(pageNumbers(2000, 2000), [1, null, 1996, 1997, 1998, 1999, 2000])
})

test('配置卡只展示可确认的点数，区分项目共享剩余、已用和不可见', () => {
  assert.equal(quotaLabel({ used: 1240, remaining: 3760 }), '本月项目剩余额度 3,760 点 · 项目共享')
  assert.equal(quotaLabel({ used: 5000, remaining: 0 }), '本月项目剩余额度 0 点 · 项目共享')
  assert.equal(quotaLabel({ used: 1240, remaining: null }), '本月项目已用 1,240 点')
  assert.equal(quotaLabel({ used: 0.0001, remaining: null }), '本月项目已用 0.0001 点')
  assert.equal(quotaLabel(null), '额度暂不可见')
})

test('索引中断时列表显示浮窗中的错误，刷新之后按已确认分片数继续', () => {
  const version = { status: 'pending', totalChunks: 40, completedChunks: 16, resume: { name: '手册.pdf' } }
  const task = { stage: 'index', error: '网络请求失败', endedAt: 1 }
  assert.deepEqual(documentProgress(version, { live: false, refreshing: false, task }), {
    text: '网络请求失败 · 已处理 16 / 40 段',
    inactive: true
  })
})

test('文档和浮窗共享当前版本的上传状态与暂停原因', async () => {
  const { currentProgress } = await import('@/app/ai/knowledge/import/import-session')
  const tasks = [
    { versionId: 'new', stage: 'upload' },
    { progress: { id: 'old', completedChunks: 16 }, stage: 'index', error: '请求中断', endedAt: 1 }
  ]
  const versions = currentProgress(tasks)
  assert.equal(versions.get('new')?.stage, 'upload')
  assert.equal(versions.get('old')?.error, '请求中断')
  assert.equal(versions.get('old')?.progress.completedChunks, 16)
})

test('只有暂停文档时也能打开检索测试查看原因，空库或仅在处理时仍禁用', async () => {
  const { canTestRetrieval } = await import('@/app/ai/knowledge/retrieval-status')
  assert.equal(canTestRetrieval(0, [{ pending: { status: 'paused' } }]), true)
  assert.equal(canTestRetrieval(1, [{ pending: null }]), true)
  assert.equal(canTestRetrieval(0, []), false)
  assert.equal(canTestRetrieval(0, [{ pending: { status: 'indexing' } }]), false)
})

test('暂停刷新后保留已处理段数，只有确认可恢复才开放继续，续跑时显示正常进度', () => {
  const version = { status: 'paused', completedChunks: 16, totalChunks: 40, resume: { name: '手册.pdf' } }
  const options = { live: false, refreshing: false }
  assert.deepEqual(documentProgress(version, options), { text: '导入已暂停 · 已处理 16 / 40 段', inactive: true })
  assert.equal(documentProgress({ ...version, resume: undefined }, options).inactive, false)
  assert.equal(documentProgress(version, { ...options, refreshing: true }).inactive, false)
  assert.deepEqual(documentProgress(version, { ...options, live: true }), {
    text: '已处理 16 / 40 段',
    inactive: false
  })
})
