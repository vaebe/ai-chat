import './offline.mjs'
import { hash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, textInput, handbook, update, other } from './import-fixtures.mjs'

const { textBytes } = await import('@/app/ai/knowledge/import/limits')
const { decodeText, splitDocument, makePlan } = await import('@/app/ai/knowledge/import/split')
const { baseDetails } = await import('@/app/ai/knowledge/server/bases')
const { workerAuthorized } = await import('@/app/ai/knowledge/server/jobs')
const { HttpError } = await import('@/lib/http')

test('首次发布恰好发生在详情的两次读取之间，刷新时统计已允许检索', async () => {
  const { stageText, api, versions } = fixture()
  const { versionId, documentId } = await stageText('A', textInput())
  const baseId = 'manuals'
  const result = await baseDetails('A', baseId, async (query, args) => {
    assert.deepEqual(args, ['A', baseId])
    if (query.includes('GROUP BY b.id')) {
      const snapshot = { id: baseId, readyCount: 0, documentCount: 1, updatedAt: new Date() }
      await api.processVersion('A', versionId, 0)
      return [snapshot]
    }
    assert.match(query, /FROM knowledge_document d LEFT JOIN document_version/)
    const v = versions.get(versionId)
    return [{ ...v, docId: documentId, docName: v.name, docUpdatedAt: new Date(), activeVersionId: versionId }]
  })
  assert.equal(result.base.documentCount, 1)
  assert.equal(result.base.readyCount, 1)
  assert.equal(result.documents[0].active.status, 'ready')
})

test('中文、混合换行、表格、代码、表情与长段的原文位置可以还原', () => {
  const text = [
    handbook,
    '\r\n\r\n上一篇：主页\n',
    '| 操作 | 限额 |\r\n| --- | --- |\n| 搜索 | 6 |\r',
    '```ts\nconst greeting="你好🌳"\n```\n',
    '🍎语句。'.repeat(360),
    '\n下一篇：新功能\n© 2026'
  ].join('')
  const chunks = splitDocument('研发.md', text)
  assert.ok(chunks.some((c) => c.prefix.includes('研发手册 › 联网工具')))
  assert.ok(chunks.some((c) => c.prefix.includes('| 操作') && c.text.includes('搜索')))
  assert.ok(chunks.some((c) => c.text.startsWith('```ts') && c.text.endsWith('```')))
  for (const c of chunks) {
    assert.ok(c.text.isWellFormed())
    assert.equal(text.slice(c.startOffset, c.endOffset), c.text)
    assert.ok(Buffer.byteLength(c.prefix + c.text) <= 2048)
    assert.doesNotMatch(c.text, /上一篇|下一篇|©/)
  }
  const long = splitDocument('极长'.repeat(75), '🍎'.repeat(1200))
  for (let i = 1; i < long.length; i++) {
    assert.equal((long[i - 1].endOffset - long[i].startOffset) / 2, 80)
    assert.ok(Buffer.byteLength(long[i].prefix + long[i].text) <= 2048)
  }
})

test('仅接受带 preparation 的直传请求和 Worker 分片，不再接受旧解析器、裸页面或空确认', async () => {
  const bytes = Buffer.from(handbook)
  const target = {
    baseId: 'manuals',
    name: '手册.md',
    requestId: 'a',
    size: bytes.length,
    digest: hash('sha256', bytes)
  }
  const env = fixture()
  for (const extra of [
    {},
    { pdfParser: 'browser' },
    { preparation: 'worker', pdfParser: 'pdfjs' },
    { preparation: 'background' }
  ]) {
    await assert.rejects(env.api.authorize('A', { ...target, ...extra }), { name: 'ZodError' })
  }
  assert.equal(env.versions.size, 0)
  for (const body of [undefined, { digest: target.digest, pages: [{ text: '假的', page: 1 }] }]) {
    const t = await env.api.authorize('A', { ...target, preparation: 'worker' })
    env.objects.set(new URL(t.url).pathname.slice(1), bytes)
    await assert.rejects(env.api.complete('A', t.versionId, body), { status: 400 })
    assert.equal(env.chunks.size, 0)
    assert.equal(env.calls.length, 0)
  }
})

test('申请和确认分别检查大小、编码、字数及切点，空白文档在 Worker 分片时拒绝', async () => {
  const env = fixture()
  assert.throws(() => makePlan('文件.txt', '   ', 'digest'), /正文/)
  for (const bytes of [Buffer.from([255]), Buffer.from('x\0y'), Buffer.from('字'.repeat(2000001))]) {
    const input = {
      name: '内容.txt',
      size: bytes.length,
      digest: hash('sha256', bytes),
      preparation: 'worker',
      requestId: String(bytes.length),
      baseId: 'manuals'
    }
    await assert.rejects(env.api.authorize('A', { ...input, size: textBytes + 1 }), { status: 413 })
    const ticket = await env.api.authorize('A', input)
    env.objects.set(new URL(ticket.url).pathname.slice(1), bytes)
    await assert.rejects(env.api.complete('A', ticket.versionId, makePlan(input.name, '正文', input.digest)), (e) =>
      [400, 413].includes(e.status)
    )
  }
  assert.equal(env.chunks.size, 0)
})

test('同名不覆盖，预览、处理、替换、跨库请求均隔离，重复和冲突按账号检查', async () => {
  const { stageText, api, preview, docs, copies, versions, calls } = fixture()
  const info = { requestId: 'same' }
  const a = await stageText('A', textInput(handbook, info))
  const b = await stageText('B', textInput(other, { ...info, baseId: 'private' }))
  assert.notEqual(a.versionId, b.versionId)
  await stageText('A', textInput(other))
  assert.equal(docs.size, 3)
  const replay = await stageText('A', textInput(handbook, info))
  assert.equal(replay.versionId, a.versionId)
  assert.equal(copies.length, 3)
  for (const args of [
    textInput(update, info),
    textInput(handbook, { ...info, baseId: 'projects' }),
    textInput(handbook, { ...info, documentId: a.documentId })
  ]) {
    await assert.rejects(stageText('A', args), { status: 409 })
  }
  await assert.rejects(api.processVersion('B', a.versionId, 0), { status: 404 })
  await assert.rejects(stageText('A', textInput(handbook, { documentId: b.documentId })), { status: 404 })
  await assert.rejects(stageText('A', textInput(handbook, { documentId: a.documentId, baseId: 'projects' })), {
    status: 404
  })
  await api.processVersion('A', a.versionId, 0)
  await assert.rejects(preview('B', a.versionId), { status: 404 })
  assert.equal((await preview('A', a.versionId)).text, handbook)
  const alias = { documentId: a.documentId, requestId: 'new' }
  const unchanged = await stageText('A', textInput(handbook, alias))
  assert.equal(unchanged.versionId, a.versionId)
  assert.equal(unchanged.unchanged, true)
  await assert.rejects(stageText('A', textInput(update, alias)), { status: 409 })
  await api.processVersion('A', unchanged.versionId, 0)
  assert.equal(calls.length, 1)
  assert.equal(versions.size, 3)
})

test('补传失败的原件不重复建版本，失败的替换不切走旧版', async () => {
  const options = { failCopy: true }
  const { stageText, api, preview, docs, versions } = fixture(options)
  const input = textInput()
  await assert.rejects(stageText('A', input), { status: 503 })
  assert.equal([...versions.values()][0].status, 'failed')
  options.failCopy = false
  const a = await stageText('A', input)
  assert.equal(versions.size, 1)
  await api.processVersion('A', a.versionId, 0)
  const next = await stageText('A', textInput(update, { documentId: a.documentId }))
  const doc = docs.get(a.documentId)
  options.embed = () => {
    throw new Error('fake model failure')
  }
  const failed = await api.processVersion('A', next.versionId, 0)
  assert.equal(failed.status, 'failed')
  assert.equal(doc.activeVersionId, a.versionId)
  assert.equal((await preview('A', a.versionId)).text, handbook)
  options.embed = undefined
  assert.equal((await api.processVersion('A', next.versionId, 0)).status, 'failed')
  const retry = await stageText('A', textInput(update, { documentId: a.documentId }))
  await api.processVersion('A', retry.versionId, 0)
  assert.equal(doc.activeVersionId, retry.versionId)
  assert.equal(doc.pendingVersionId, null)
  assert.equal(versions.get(a.versionId).status, 'superseded')
  assert.equal((await preview('A', retry.versionId)).text, update)
})

test('文档更新时新提交旧版也要提示冲突，已登记的重复请求按原版本回放', async () => {
  const { stageText, api } = fixture()
  const original = textInput()
  const { documentId, versionId } = await stageText('A', original)
  await api.processVersion('A', versionId, 0)
  const pending = await api.authorize('A', {
    baseId: 'manuals',
    documentId,
    name: '手册.md',
    preparation: 'worker',
    size: Buffer.byteLength(update),
    digest: hash('sha256', update),
    requestId: 'pending'
  })
  await assert.rejects(stageText('A', textInput(handbook, { documentId })), { status: 409 })
  assert.equal((await stageText('A', original)).versionId, versionId)
  assert.equal(
    (
      await api.authorize('A', {
        baseId: 'manuals',
        documentId,
        name: '手册.md',
        preparation: 'worker',
        size: Buffer.byteLength(update),
        digest: hash('sha256', update),
        requestId: 'other'
      })
    ).versionId,
    pending.versionId
  )
})

for (const failure of ['费用待核对', '结算后落库失败']) {
  test(failure + '时，失败即停，重复批次不再调用模型，保留已记录用量', async () => {
    const usage = new Map()
    const { stageText, api, calls, chunks, versions } = fixture({
      embed({ id }, attempt) {
        if (usage.has(id)) throw new HttpError(409, '该批次已提交或等待用量核对')
        if (attempt === 2 && failure === '费用待核对') {
          usage.set(id, 'unknown')
          throw new HttpError(503, '向量服务暂不可用')
        }
        usage.set(id, 'settled')
      },
      beforeBatchWrite(v) {
        if (failure === '结算后落库失败' && v.completedChunks === 16 && calls.length === 2)
          throw new Error('模拟落库失败')
      }
    })
    const { versionId } = await stageText('A', textInput('# 使用手册\n说明\n'.repeat(20)))
    const run = () => api.processVersion('A', versionId, versions.get(versionId).completedChunks)
    assert.equal((await run()).completedChunks, 16)
    const failed = await run()
    assert.equal(failed.status, 'failed')
    assert.equal(failed.completedChunks, 16)
    assert.equal(versions.get(versionId).leaseId, null)
    assert.equal((await run()).status, 'failed')
    assert.deepEqual(
      calls.map((c) => c.texts.length),
      [16, 4]
    )
    assert.deepEqual([...usage.values()], ['settled', failure === '费用待核对' ? 'unknown' : 'settled'])
    assert.equal(chunks.get(versionId).filter((c) => c.embedding).length, 16)
  })
}

test('过期领取被新任务接替，旧提交不能覆盖；删除后进行中的任务和重复请求都失效', async () => {
  for (const remove of [false, true]) {
    const pause = Promise.withResolvers(),
      started = Promise.withResolvers()
    const { stageText, api, tick, docs, calls } = fixture({
      embed(_, n) {
        if (n === 1) {
          started.resolve()
          return pause.promise
        }
      }
    })
    const input = textInput()
    const a = await stageText('A', input)
    const late = api.processVersion('A', a.versionId, 0)
    await started.promise
    assert.equal((await api.processVersion('A', a.versionId, 0)).status, 'indexing')
    assert.equal(calls.length, 1)
    const doc = docs.get(a.documentId)
    if (remove) {
      doc.deleted = true
      await assert.rejects(stageText('A', input), { status: 404 })
    } else {
      tick(61000)
      assert.equal((await api.processVersion('A', a.versionId, 0)).status, 'ready')
    }
    pause.resolve()
    await assert.rejects(late, { status: remove ? 404 : 409 })
    assert.equal(doc.activeVersionId, remove ? null : a.versionId)
  }
})

test('并发重交合并为一个原件，每个账号最多同时处理两份文档', async () => {
  const paused = Promise.withResolvers()
  const { stageText, api, calls, copies } = fixture({
    embed({ userId }) {
      if (userId === 'A') return paused.promise
    }
  })
  const same = textInput()
  const [a, repeat] = await Promise.all([stageText('A', same), stageText('A', same)])
  assert.equal(a.versionId, repeat.versionId)
  assert.equal(copies.length, 1)
  const second = await stageText('A', textInput(other))
  const third = await stageText('A', textInput(update))
  const b = await stageText('B', textInput(handbook, { baseId: 'private' }))
  const active = [a, second].map((item) => api.processVersion('A', item.versionId, 0))
  await assert.rejects(api.processVersion('A', third.versionId, 0), { status: 429 })
  assert.equal((await api.processVersion('B', b.versionId, 0)).status, 'ready')
  assert.equal(calls.length, 3)
  paused.resolve()
  await Promise.all(active)
  assert.equal((await api.processVersion('A', third.versionId, 0)).status, 'ready')
})

test('单页原文拒绝越界页码', async () => {
  const { stageText, api, preview } = fixture()
  const { versionId } = await stageText('A', textInput())
  await api.processVersion('A', versionId, 0)
  assert.equal((await preview('A', versionId, 1)).text, handbook)
  await assert.rejects(preview('A', versionId, 2), { status: 400 })
})

test('读取原件期间发布新版，旧版不能作为当前预览返回', async () => {
  const { stageText, api, preview, files } = fixture()
  const first = await stageText('A', textInput())
  await api.processVersion('A', first.versionId, 0)
  const next = await stageText('A', textInput(update, { documentId: first.documentId }))
  const read = files.get
  files.get = async (...args) => {
    const bytes = await read(...args)
    await api.processVersion('A', next.versionId, 0)
    return bytes
  }
  await assert.rejects(preview('A', first.versionId, 1), { status: 404 })
  files.get = read
  assert.equal((await preview('A', next.versionId, 1)).text, update)
})

test('删除库后预览和处理均被拦截，私有原件不再读取', async () => {
  const { stageText, api, preview, bases, objects, reads, copies } = fixture()
  const a = await stageText('A', textInput('保留原文', { name: '笔记.txt' }))
  await api.processVersion('A', a.versionId, 0)
  assert.equal((await preview('A', a.versionId)).name, '笔记.txt')
  objects.set('rag/' + copies[0].to, new TextEncoder().encode('已被改动'))
  await assert.rejects(preview('A', a.versionId), { status: 409 })
  bases.delete('A')
  await assert.rejects(preview('A', a.versionId), { status: 404 })
  await assert.rejects(api.processVersion('A', a.versionId, 0), { status: 404 })
  assert.equal(reads.length, 3)
})

test('内部入口只接收正确路径、非空服务凭据和完整 Bearer 值', () => {
  const request = (token, path = 'jobs') =>
    new Request('https://offline.invalid/api/knowledge/' + path, { headers: { authorization: 'Bearer ' + token } })
  assert.equal(workerAuthorized(request('x'), 'x'), true)
  assert.equal(workerAuthorized(request('x', 'jobs/other'), 'x'), false)
  assert.equal(workerAuthorized(request('x'), 'y'), false)
  assert.equal(workerAuthorized(request('undefined'), undefined), false)
  assert.equal(workerAuthorized(request(''), ''), false)
})

test('200 万字 Markdown 文件与 TXT 粘贴内容通过分片校验，保留原文偏移并分批处理', async () => {
  const text = '甲'.repeat(49_999) + '📖' + '正文。'.repeat(650_000)
  for (const name of ['手册.MD', '手册.txt']) {
    const env = fixture()
    const { versionId: id } = await env.stageText('A', textInput(text, { name }))
    const chunks = env.chunks.get(id)
    assert.ok(chunks.length > 3000)
    assert.equal(chunks.at(-1).endOffset, text.length)
    for (const c of chunks) assert.ok(c.text === text.slice(c.startOffset, c.endOffset))
    assert.equal((await env.api.processVersion('A', id, 0)).completedChunks, 16)
  }
})

test('文本限制按 Unicode 码点计数，长文本分页不截断补充字符', async () => {
  assert.equal(decodeText(Buffer.from('\uFEFF' + '📖'.repeat(2_000_000))).length, 4_000_000)
  assert.throws(() => decodeText(Buffer.from('📖'.repeat(2_000_000) + 'a')), { status: 413 })
  const env = fixture()
  const text = '甲'.repeat(49_999) + '📖尾'
  const { versionId: id } = await env.stageText('A', textInput(text))
  while (env.versions.get(id).status !== 'ready') {
    const current = await env.api.processVersion('A', id, env.versions.get(id).completedChunks)
    assert.ok(current.status === 'indexing' || current.status === 'ready')
  }
  const a = await env.preview('A', id, 1)
  const b = await env.preview('A', id, 2)
  assert.equal(a.pages, 2)
  assert.equal(a.startOffset, 0)
  assert.equal(b.startOffset, 49_999)
  assert.equal(b.text, '📖尾')
  assert.ok(a.text + b.text === text)
  await assert.rejects(env.preview('A', id, 3), { status: 400 })
})

test('密集短标题不会使未超字数上限的 Markdown 因分段过多被拒绝', () => {
  const text = '# 小节\n文字\n'.repeat(12_001)
  const chunks = splitDocument('密集标题.md', text)
  assert.ok(chunks.length < 12000)
  assert.equal(chunks[0].startOffset, 0)
  assert.equal(chunks.at(-1).endOffset, text.length)
  for (const chunk of chunks) assert.equal(text.slice(chunk.startOffset, chunk.endOffset), chunk.text)
})

test('替换回正式版原内容时，旧任务迟到的最后一批不能覆盖用户选择', async () => {
  const { stageText, api, docs } = fixture()
  const a = await stageText('A', textInput())
  await api.processVersion('A', a.versionId, 0)
  const target = { documentId: a.documentId }
  const b = await stageText('A', textInput('# title\n内容\n'.repeat(20), target))
  assert.equal((await api.processVersion('A', b.versionId, 0)).completedChunks, 16)
  const latest = await stageText('A', textInput(handbook, target))
  assert.equal(latest.versionId, a.versionId)
  assert.equal(latest.status, 'ready')
  assert.equal(docs.get(a.documentId).pendingVersionId, null)
  await assert.rejects(api.processVersion('A', b.versionId, 16), { status: 404 })
  await api.processVersion('A', latest.versionId, 0)
  assert.equal(docs.get(a.documentId).activeVersionId, latest.versionId)
})

test('原件复制失败后可以立即从页面发起新请求，旧确认失效', async () => {
  const options = { failCopy: true }
  const { stageText, api, docs, versions } = fixture(options)
  await assert.rejects(stageText('A', textInput()), { status: 503 })
  const [failed] = versions.values()
  assert.equal((await api.status('A', failed.id)).canReplace, true)
  options.failCopy = false
  const next = await stageText('A', textInput(handbook, { documentId: failed.documentId }))
  await assert.rejects(api.complete('A', failed.id, {}), { status: 404 })
  assert.equal(docs.get(failed.documentId).pendingVersionId, next.versionId)
})

test('正常版权条款可检索，独立版权年份仍按页脚处理', () => {
  for (const text of [
    '版权所有人可以在 7 天内申请撤回授权。',
    'Copyright law permits schools to copy up to 10 pages.'
  ]) {
    assert.equal(splitDocument('条款.txt', text)[0].text, text)
    const chunks = splitDocument('条款.txt', '引言\n' + text + '\n结论\n© 2026')
    assert.ok(chunks.some((c) => c.text.includes(text)))
    assert.ok(!chunks.some((c) => c.text.includes('©')))
  }
})
