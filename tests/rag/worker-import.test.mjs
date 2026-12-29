import './offline.mjs'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { test } from 'node:test'
import { useNodePdf } from './pdfjs-node.mjs'
import { fixture } from './import-fixtures.mjs'
import { docxSample, pdfFromObjects, pdfSample } from './file-samples.mjs'

const { makePlan } = await import('@/app/ai/knowledge/import/split')
const { validatePlan } = await import('@/app/ai/knowledge/import/server/validate-plan')
const { llamaParse } = await import('@/app/ai/knowledge/import/server/cloud')
const { pluginFor } = await import('@/app/ai/knowledge/import/formats')

const { importFile } = await import('@/app/ai/knowledge/import/import-file')

function mockRequests(env) {
  return async (url, init) => {
    if (init.method === 'PUT') {
      const bytes = new Uint8Array(await init.body.arrayBuffer())
      assert.equal(hash('sha256', bytes), init.headers.digest)
      assert.equal(init.credentials, 'omit')
      env.objects.set(new URL(url).pathname.slice(1), bytes)
      return new Response()
    }
    const body = init.body && JSON.parse(typeof init.body === 'string' ? init.body : await init.body.text())
    if (url.endsWith('/process')) {
      assert.equal(init.method, 'POST')
      const id = url.split('/').at(-2)
      const data = await env.api.processVersion('A', id, body.offset, body.resume)
      return Response.json({ code: 0, data })
    }
    const [, id, action] = url.match(/^\/api\/knowledge\/uploads(?:\/([^/]+)\/(complete|plan|recognize))?$/)
    const { api } = env
    const data = await (action === 'complete'
      ? api.complete('A', id, body)
      : action === 'plan'
        ? api.signPlan('A', id, body)
        : action === 'recognize'
          ? api.recognize('A', id)
          : api.authorize('A', body))
    return Response.json({ code: 0, data })
  }
}
function run(env, file, mode = 'browser') {
  return importFile(
    { file, mode, target: { name: file.name, requestId: 'task', baseId: 'manuals' } },
    () => {},
    mockRequests(env)
  )
}
async function finish(env, id) {
  const offset = env.versions.get(id).completedChunks
  const count = env.chunks.get(id).length
  for (let n = offset; n < count; n += 16) await env.api.processVersion('A', id, n)
  assert.equal((await env.api.status('A', id)).status, 'ready')
  await assert.rejects(env.api.status('B', id), { status: 404 })
  assert.equal(env.calls.length, Math.ceil(count / 16))
}

// 用已发布的分片模拟关键词召回，分词、排序和来源页码沿用产品检索流程。
async function searchImported(env, versionId, query) {
  const { retrieve } = await import('@/app/ai/knowledge/search/retrieval')
  const { tokenize } = await import('@/app/ai/knowledge/search/profile')
  const { documentId, name, totalChunks } = env.versions.get(versionId)
  assert.equal(env.docs.get(documentId).activeVersionId, versionId)
  return retrieve(
    { userId: 'A', baseIds: ['manuals'], requestId: 'query', query },
    {
      corpus: async () => ({ status: 'ready', documents: [{ id: documentId, name, versionId, totalChunks }] }),
      embed: async () => [],
      candidates: async ({ terms }) =>
        env.chunks.get(versionId).flatMap((chunk, ordinal) => {
          const words = tokenize(chunk.text)
          const keywordScore = terms.filter((term) => words.includes(term)).length
          if (!keywordScore || !chunk.embedding) return []
          return [
            {
              ...chunk,
              documentId,
              name,
              versionId,
              chunkId: String(ordinal),
              vector: chunk.embedding,
              score: 0,
              keywordScore,
              keywordRank: 1
            }
          ]
        })
    }
  )
}

test('自动 PDF 保留短标题、真空白页和单独页码，末页仍有索引，零识别请求', async (t) => {
  useNodePdf(t)
  const cloud = llamaParse('offline', assert.fail)
  const env = fixture({ cloud })
  const bytes = pdfSample(['前言', '正文内容', {}, '4', '末页关键词'])
  const { versionId: id } = await run(env, new File([bytes], '手册.pdf'), 'auto')
  const full = await env.preview('A', id)
  assert.equal(full.pages, 5)
  assert.equal(full.text, '前言\n正文内容\n\n4\n末页关键词')
  assert.equal((await env.preview('A', id, 3)).text, '')
  assert.deepEqual(
    env.chunks.get(id).map((chunk) => chunk.page),
    [1, 2, 4, 5]
  )
  const result = await searchImported(env, id, '末页关键词')
  assert.equal(result.selected[0].page, 5)
  assert.equal(result.selected[0].text, '末页关键词')
})

test('TXT、Markdown 和 DOCX 在浏览器切段，统一分批向量化并可预览', async () => {
  const text = '字'.repeat(2_000_000)
  for (const [name, bytes, keyword] of [
    ['a.TXT', text, '字'],
    ['b.md', '# 使用手册\n正文', '使用手册'],
    ['c.docx', docxSample(), '检索规则']
  ]) {
    const env = fixture()
    const { versionId: id } = await run(env, new File([bytes], name))
    assert.equal(env.versions.get(id).status, 'ready')
    assert(env.chunks.get(id).some((c) => c.text.includes(keyword)))
    if (name.endsWith('.md')) assert.equal(env.chunks.get(id)[0].headingPath, '使用手册')
    if (name.endsWith('.docx')) assert.equal(env.chunks.get(id)[2].paragraph, 3)
    await finish(env, id)
    assert((await env.preview('A', id)).text.includes(keyword))
  }
  assert.throws(() => pluginFor('not.txt.exe'), { status: 400 })
})

test('超出函数请求上限的 PDF 分片走签名直传，服务端不再解析原件', async () => {
  const env = fixture()
  const bytes = pdfSample(['一', '二'])
  const name = '手册.pdf'
  const pages = [
    { page: 1, text: '中文'.repeat(260000) },
    { page: 2, text: '末页' }
  ]
  const digest = hash('sha256', bytes)
  const ticket = await env.api.authorize('A', {
    name,
    preparation: 'worker',
    baseId: 'manuals',
    requestId: 't',
    digest,
    size: bytes.length
  })
  const id = ticket.versionId
  env.objects.set('rag/staging/' + id, bytes)
  const json = Buffer.from(JSON.stringify(makePlan(name, pages, digest)))
  const planFile = { size: json.length, digest: hash('sha256', json) }
  await assert.rejects(env.api.signPlan('B', id, planFile), { status: 404 })
  const put = await env.api.signPlan('A', id, planFile)
  env.objects.set(new URL(put.url).pathname.slice(1), json)
  await env.api.complete('A', id, { planFile })
  assert.equal(env.chunks.get(id).at(-1).page, 2)
  await finish(env, id)
  assert.equal((await env.preview('A', id, 2)).text, '末页')
})

test('解析结果不可越过页边界，不接受错版本、越界切点、伪造页码或超出单段字节预算', () => {
  const bytes = pdfSample()
  const digest = hash('sha256', bytes)
  const pages = [
    { page: 1, text: '一' },
    { page: 2, text: '二' }
  ]
  for (const change of [
    (p) => (p.digest = 'other'),
    (p) => (p.spans[0][1] = 3),
    (p) => (p.spans[0][2] = 2),
    (p) => (p.spans[1][0] = 100),
    (p) => (p.labels[p.spans[0][5]] = '字'.repeat(800))
  ]) {
    const plan = makePlan('d.pdf', pages, digest)
    change(plan)
    assert.throws(() => validatePlan('d.pdf', digest, bytes, plan, false), { status: 400 })
  }
})

test('DOCX 云端解析使用真实 MIME 和文件扩展名，只提交一次，任务号不发给浏览器', async () => {
  const { env, requests, uploads } = captureCloud(['标题和正文'])
  const bytes = docxSample()
  const name = '云端.docx',
    digest = hash('sha256', bytes)
  const { versionId: id } = await env.api.authorize('A', {
    baseId: 'manuals',
    name,
    requestId: 'c',
    preparation: 'worker-cloud',
    size: bytes.length,
    digest
  })
  env.objects.set('rag/staging/' + id, bytes)
  await assert.rejects(env.api.recognize('B', id), { status: 404 })
  assert.deepEqual(await env.api.recognize('A', id), { status: 'pending' })
  const result = await env.api.recognize('A', id)
  assert.deepEqual(uploads, [bytes])
  assert.deepEqual(
    requests.map(({ method }) => method),
    ['POST', 'GET']
  )
  const body = requests[0].body
  assert.equal(body.get('file').name, 'document.docx')
  assert.equal(body.get('file').type, pluginFor(name).mime)
  assert.equal(JSON.parse(body.get('configuration')).page_ranges, undefined)
  assert.equal(result.pages[0].text, '标题和正文')
  await env.api.complete('A', id, makePlan(name, result.pages, digest))
  await finish(env, id)
  assert.equal((await env.preview('A', id, 1)).text, '标题和正文')
  await assert.rejects(env.api.recognize('A', id), { status: 409 })
})

test('DOCX 替换时云端只返回空白，服务端立即结束失败版本，保留旧版并允许重新导入', async () => {
  const { env, uploads } = captureCloud(['', '  '])
  const name = '手册.docx'
  const original = await run(env, new File([docxSample(['OldContent'])], name))
  const bytes = docxSample(['NewContent'])
  const target = { name, baseId: 'manuals', documentId: original.documentId }
  const ticket = await env.api.authorize('A', {
    ...target,
    requestId: 'empty',
    preparation: 'worker-cloud',
    digest: hash('sha256', bytes),
    size: bytes.length
  })
  env.objects.set(new URL(ticket.url).pathname.slice(1), bytes)
  assert.deepEqual(await env.api.recognize('A', ticket.versionId), { status: 'pending' })
  await assert.rejects(env.api.recognize('A', ticket.versionId), /云端未识别到可建立索引的正文/)
  const status = await env.api.status('A', ticket.versionId)
  assert.equal(status.status, 'failed')
  assert.equal(status.canReplace, true)
  assert.equal((await searchImported(env, original.versionId, 'OldContent')).selected[0].text, 'OldContent')
  const retry = await importFile(
    { file: new File([bytes], name), mode: 'browser', target: { ...target, requestId: 'retry' } },
    () => {},
    mockRequests(env)
  )
  assert.equal((await env.preview('A', retry.versionId)).text, 'NewContent')
  assert.equal(uploads.length, 1)
})

test('未配置服务时显式选择云端会失败，不自动改变导入方式', async () => {
  const env = fixture()
  await assert.rejects(run(env, new File([docxSample()], 'a.docx'), 'cloud'), /云端解析未启用/)
  assert.equal(env.objects.size, 0)
})

test('扩展一个按页返回的插件即可共用上传、分片、索引和预览', async (t) => {
  const { plugins } = await import('@/app/ai/knowledge/import/formats')
  const extension = '.slides'
  plugins.push({
    extension,
    hint: '测试幻灯片',
    mime: 'application/test',
    limit: 1024,
    output: 'pages',
    read: async () => [
      { page: 1, text: '封面' },
      { page: 2, text: '内容' }
    ]
  })
  t.after(() => plugins.pop())
  const env = fixture()
  const { versionId: id } = await run(env, new File(['sample'], '手册.slides'))
  assert.equal(env.chunks.get(id)[1].page, 2)
  await finish(env, id)
  assert.equal((await env.preview('A', id, 2)).text, '内容')
})

test('Worker 向各自浮窗报告实际来源和点数，重选已完成版本时不再显示旧消耗', async () => {
  for (const [source, credits] of [
    ['personal', 9],
    ['site', 0],
    ['personal', null]
  ]) {
    let submissions = 0
    const env = fixture({
      cloud: {
        source,
        async parse() {
          submissions++
          return { status: 'ready', pages: [{ page: 1, text: '正文' }], credits }
        }
      }
    })
    const file = new File([docxSample()], '手册.docx')
    const target = { name: file.name, baseId: 'manuals', requestId: 'initial' }
    const input = { file, target, mode: 'cloud', cloudSource: source }
    const usage = []
    const notify = (update) => {
      if (update.usage) usage.push(update.usage)
    }
    const { documentId } = await importFile(input, notify, mockRequests(env))
    assert.deepEqual(usage, [{ source, credits }])
    usage.length = 0
    const retry = { ...input, target: { ...target, documentId, requestId: 'again' } }
    assert.equal((await importFile(retry, notify, mockRequests(env))).status, 'ready')
    assert.deepEqual(usage, [])
    assert.equal(submissions, 1)
  }
})

test('云端额度不足时停止等待并通知失败，允许用户重新选择解析方式', async () => {
  const env = fixture({ cloud: llamaParse('fake', async () => new Response(null, { status: 402 })) })
  const bytes = docxSample()
  await assert.rejects(run(env, new File([bytes], 'error.docx'), 'cloud'), /额度不足/)
  const [first] = env.versions.values()
  const status = await env.api.status('A', first.id)
  assert.equal(status.status, 'failed')
  assert.equal(status.canReplace, true)
  assert.equal(env.calls.length, 0)
})

test('Worker 等上一批成功后才请求下一批，重发已保存批次不会再次向量化', async () => {
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const env = fixture({
    async embed(_, n) {
      if (n === 1) {
        started.resolve()
        await gate.promise
      }
    }
  })
  const file = new File(['字'.repeat(25_000)], 'manual.txt')
  const request = mockRequests(env)
  const offsets = []
  const importing = importFile(
    { file, mode: 'browser', target: { name: file.name, baseId: 'manuals', requestId: 'serial' } },
    () => {},
    async (url, init) => {
      if (url.endsWith('/process')) offsets.push(JSON.parse(init.body).offset)
      return request(url, init)
    }
  )
  await started.promise
  try {
    assert.deepEqual(offsets, [0])
    const [id] = env.versions.keys()
    assert.equal((await env.api.processVersion('A', id, 0)).completedChunks, 0)
    assert.equal(env.calls.length, 1)
  } finally {
    gate.resolve()
  }
  const result = await importing
  assert.equal(result.status, 'ready')
  assert.ok(offsets.length >= 3)
  assert.deepEqual(
    offsets,
    Array.from({ length: Math.ceil(result.totalChunks / 16) }, (_, i) => 16 * i)
  )
  assert.ok(env.calls.every((call) => call.texts.length <= 16))
  await env.api.processVersion('A', result.versionId, 0)
  assert.equal(env.calls.length, offsets.length)
})

test('未确认的第二批失败时立即停止，主动重选相同文件只继续失败批次', async () => {
  const env = fixture({
    embed(_, n) {
      if (n === 2) throw new Error('failed')
    }
  })
  const file = new File(['字'.repeat(25_000)], 'manual.txt')
  await assert.rejects(run(env, file), /处理失败/)
  assert.equal(env.calls.length, 2)
  const [version] = env.versions.values()
  assert.equal(version.completedChunks, 16)
  assert.equal(version.status, 'failed')
  assert.ok(!env.docs.get(version.documentId).activeVersionId)
  const retry = await importFile(
    {
      file,
      mode: 'browser',
      target: { name: file.name, baseId: 'manuals', documentId: version.documentId, requestId: 'retry' }
    },
    () => {},
    mockRequests(env)
  )
  assert.equal(retry.versionId, version.id)
  assert.equal(env.copies.length, 1)
  assert.deepEqual(env.calls[1].texts, env.calls[2].texts)
  assert.equal(env.calls.length, Math.ceil(version.totalChunks / 16) + 1)
  assert.equal(retry.status, 'ready')
})

test('中途退出后重新导入同一文件从第 17 段开始，发布前旧版一直可查', async () => {
  const env = fixture()
  const name = 'manual.txt'
  const previous = await run(env, new File(['原来的内容'], name))
  const file = new File(['字'.repeat(25000)], name)
  const target = { name, baseId: 'manuals', requestId: 'interrupted', documentId: previous.documentId }
  const request = mockRequests(env)
  const doc = () => env.docs.get(target.documentId)
  await assert.rejects(
    importFile(
      { file, mode: 'browser', target },
      () => {},
      async (url, init) => {
        if (url.endsWith('/process') && JSON.parse(init.body).offset === 16) throw new Error('关闭标签页')
        return request(url, init)
      }
    ),
    /关闭标签页/
  )
  const interrupted = doc().pendingVersionId
  env.tick(120000)
  assert.equal(env.versions.get(interrupted).completedChunks, 16)
  assert.equal(doc().activeVersionId, previous.versionId)
  assert.equal((await env.preview('A', previous.versionId)).text, '原来的内容')
  const offsets = []
  const result = await importFile(
    { file, mode: 'browser', target: { ...target, requestId: 'new' } },
    () => {},
    async (url, init) => {
      if (url.endsWith('/process')) offsets.push(JSON.parse(init.body).offset)
      return request(url, init)
    }
  )
  assert.equal(offsets[0], 16)
  assert.equal(result.versionId, interrupted)
  assert.equal(env.copies.length, 2)
  assert.equal(doc().activeVersionId, result.versionId)
  assert.equal((await env.api.processVersion('A', interrupted, 16)).status, 'ready')
})

test('自动 PDF 全为空白插页时明确提示无可索引内容，不上传也不请求识别', async (t) => {
  useNodePdf(t)
  const request = t.mock.fn(assert.fail)
  const env = fixture({ cloud: llamaParse('offline', request) })
  const file = new File([pdfSample([{}, {}])], '白纸.pdf')
  await assert.rejects(run(env, file, 'auto'), /没有可建立索引的正文/)
  assert.equal(request.mock.callCount(), 0)
  assert.equal(env.objects.size, 0)
})

test('全扫描 PDF 先保留所有待识别页，自动导入只提交一次原件并取得逐页结果', async (t) => {
  useNodePdf(t)
  const bytes = pdfSample(['', '', ''])
  const { env, requests, uploads } = captureCloud(['正文1', '正文2', '正文3'])
  const { versionId: id } = await run(env, new File([bytes], '扫描.pdf'), 'auto')
  assert.deepEqual(uploads, [bytes])
  assert.deepEqual(
    requests.map(({ method }) => method),
    ['POST', 'GET']
  )
  assert.equal((await env.preview('A', id)).text, '正文1\n正文2\n正文3')
})

test('自动 PDF 无法打开、受密码保护、页树损坏或超限时停止，不回退整份识别', async (t) => {
  useNodePdf(t)
  const request = t.mock.fn(assert.fail)
  const env = fixture({ cloud: llamaParse('offline', request) })
  const raw = new TextDecoder().decode(pdfSample(['first', 'second', 'third']))
  const key = '0'.repeat(64)
  const protectedPdf = raw.replace(
    '/Root 1 0 R',
    `/Root 1 0 R /Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${key}> /U <${key}> >>`
  )
  for (const [bytes, reason] of [
    ['%PDF-1.7\nbroken', /损坏/],
    [protectedPdf, /密码保护/],
    [raw.replace('4 0 R 6 0 R 8 0 R', '4 0 R 0 0 R 8 0 R'), /页序/],
    [pdfSample(Array(2001).fill({})), /页数过多/]
  ]) {
    await assert.rejects(run(env, new File([bytes], '异常.pdf'), 'auto'), reason)
  }
  assert.equal(request.mock.callCount(), 0)
  assert.equal(env.objects.size, 0)
})

test('自动 PDF 遇到尚不能识别的部分页面，提示原页码和原因，避免静默漏页', async (t) => {
  useNodePdf(t)
  const env = fixture()
  const file = new File([pdfSample(['first', '', {}, 'last'])], '混合.pdf')
  await assert.rejects(run(env, file, 'auto'), /第 2 页.*未提取到文字/)
  assert.equal(env.calls.length, 0)
})

test('未启用云端时，连续扫描页合并提示原页码范围，保留独立的图文页及原因', async (t) => {
  useNodePdf(t)
  const env = fixture()
  const file = new File(
    [pdfSample(['first', '', '', '', {}, { text: 'title', drawing: '40 420 310 120 re f' }, 'last'])],
    '讲义.pdf'
  )
  await assert.rejects(run(env, file, 'auto'), /第 2–4 页.*未提取到文字.*第 6 页.*未提取的图文/)
  assert.equal(env.objects.size, 0)
})

test('自动识别仅在服务未启用时列出受影响页码，服务端文案变化不影响判断', async (t) => {
  useNodePdf(t)
  const file = new File([pdfSample(['first', ''])], '讲义.pdf')
  const input = { file, mode: 'auto', target: { name: file.name, requestId: 'unavailable', baseId: 'manuals' } }
  const attempt = (code, msg) =>
    importFile(
      input,
      () => {},
      async () => Response.json({ code, msg }, { status: code })
    )
  await assert.rejects(attempt(424, '缺少解析服务配置'), /第 2 页.*未提取到文字/)
  await assert.rejects(attempt(400, '申请无效'), { message: '申请无效' })
})

test('重选同一云端 PDF 复用原件和解析结果，只补未写入的向量', async (t) => {
  useNodePdf(t)
  const pages = Array.from({ length: 18 }, (_, i) => '报告正文 ' + (i + 1))
  const { env, uploads, requests } = captureCloud(pages, (_, n) => {
    if (n === 2) throw new Error('failed')
  })
  const file = new File([pdfSample(pages)], '报告.pdf')
  await assert.rejects(run(env, file, 'cloud'), /处理失败/)
  const [version] = env.versions.values()
  const target = { name: file.name, baseId: 'manuals', documentId: version.documentId, requestId: 'retry' }
  const request = t.mock.fn(mockRequests(env))
  const retry = await importFile({ file, target, mode: 'cloud' }, () => {}, request)
  assert.equal(retry.versionId, version.id)
  assert.equal(retry.status, 'ready')
  assert.deepEqual(
    request.mock.calls.map((c) => c.arguments[0]),
    ['/api/knowledge/uploads', '/api/knowledge/versions/' + version.id + '/process']
  )
  assert.equal(uploads.length, 1)
  assert.equal(requests.length, 2)
  assert.equal(env.copies.length, 1)
  assert.deepEqual(
    env.calls.map((c) => c.texts.length),
    [16, 2, 2]
  )
})

function captureCloud(texts, embed) {
  const uploads = []
  const requests = []
  const cloud = llamaParse('offline', async (url, init) => {
    requests.push(init)
    if (init.method === 'POST' && url.endsWith('/parse/upload')) {
      uploads.push(new Uint8Array(await init.body.get('file').arrayBuffer()))
      return Response.json({ id: 'server-job' })
    }
    assert.equal(init.method, 'GET')
    assert.equal(url, 'https://api.cloud.llamaindex.ai/api/v2/parse/server-job?expand=markdown,usage')
    return Response.json({
      job: { id: 'server-job', status: 'COMPLETED' },
      markdown: { pages: texts.map((markdown, i) => ({ page_number: i + 1, success: true, markdown })) }
    })
  })
  return { env: fixture({ cloud, embed }), uploads, requests }
}

async function pageImages(bytes, expectedCount, numbers) {
  const { getDocument } = await import('./pdfjs-node.mjs')
  const task = getDocument({ data: bytes.slice(), disableFontFace: true, useSystemFonts: false })
  try {
    const doc = await task.promise
    assert.equal(doc.numPages, expectedCount)
    const images = []
    for (const n of numbers) {
      const page = await doc.getPage(n)
      const viewport = page.getViewport({ scale: 0.5 })
      const { canvas, context } = doc.canvasFactory.create(viewport.width, viewport.height)
      await page.render({ canvasContext: context, viewport }).promise
      images.push(hash('sha256', canvas.toBuffer('image/png')))
    }
    return images
  } finally {
    await task.destroy()
  }
}

test('仅填充白底、绘制空格或裁剪路径的插页在原位留空，零识别请求', async (t) => {
  useNodePdf(t)
  const original = pdfSample([
    'First',
    { drawing: 'q 1 g 0 0 612 792 re f Q' },
    '   ',
    { drawing: 'q 0 0 612 792 re W n Q' },
    'Last'
  ])
  const { env, uploads } = captureCloud([])
  const { versionId: id } = await run(env, new File([original], '白底.pdf'), 'auto')
  assert.equal(uploads.length, 0)
  assert.equal((await env.preview('A', id)).text, 'First\n\n\n\nLast')
})

test('无文字的纯色页和单根分隔线留空，实心局部色块和扫描正文仍需识别', async (t) => {
  useNodePdf(t)
  const original = pdfSample([
    { drawing: 'q 0.8 0.9 1 rg 0 0 612 792 re f Q' },
    { drawing: 'q 1 w 40 730 m 570 730 l S Q' },
    { drawing: 'q 0.2 g 40 400 210 160 re f Q' },
    ''
  ])
  const { env, uploads } = captureCloud(['局部图形', '扫描正文'])
  const { versionId: id } = await run(env, new File([original], '装饰插页.pdf'), 'auto')
  assert.equal(uploads.length, 1)
  assert.deepEqual(await pageImages(uploads[0], 2, [1, 2]), await pageImages(original, 4, [3, 4]))
  assert.equal((await env.preview('A', id)).text, '\n\n局部图形\n扫描正文')
})

test('两页同样只读到页码，自动 PDF 仅提交还有扫描正文的一页', async (t) => {
  useNodePdf(t)
  const { scanDrawing } = await import('./file-samples.mjs')
  const original = pdfSample(['7', { text: '7', drawing: scanDrawing }])
  const { env, uploads } = captureCloud(['扫描正文'])
  const { versionId: id } = await run(env, new File([original], '页码.pdf'), 'auto')
  assert.equal(uploads.length, 1)
  assert.deepEqual(await pageImages(uploads[0], 1, [1]), await pageImages(original, 2, [2]))
  assert.equal((await env.preview('A', id)).text, '7\n扫描正文')
})

const codeScreenshot = 'q 0.2 g 40 420 310 120 re f 1 g BT /F1 14 Tf 58 500 Td (const CodeCaptureWord = 42) Tj ET Q\n'

test('OCR 文字层与扫描正文逐行对齐时保留本地，仅提交多出截图和只读到页码的两页', async (t) => {
  useNodePdf(t)
  const { rasterDrawing } = await import('./file-samples.mjs')
  const body = 'BT /F1 14 Tf 24 TL 36 745 Td (First line of the text) Tj T* (Second line is longer) Tj ET\n'
  const layer = 'q 3 Tr ' + body + ' Q'
  const scan = await rasterDrawing(body)
  const original = pdfSample([
    { drawing: scan + layer },
    { drawing: (await rasterDrawing(body + codeScreenshot)) + layer },
    { drawing: scan + 'BT /F1 14 Tf 300 30 Td (3) Tj ET' }
  ])
  const { env, uploads } = captureCloud(['含代码截图', '扫描正文'])
  const { versionId: id } = await run(env, new File([original], '文字层.pdf'), 'auto')
  assert.equal(uploads.length, 1)
  assert.deepEqual(await pageImages(uploads[0], 2, [1, 2]), await pageImages(original, 3, [2, 3]))
  assert.equal((await env.preview('A', id)).text, 'First line of the text\nSecond line is longer\n含代码截图\n扫描正文')
})

test('相同纯色背景和分隔线只作装饰，额外的柱状图与公式各随正文提交', async (t) => {
  useNodePdf(t)
  const decoration = 'q 0.8 0.9 1 rg 0 0 612 792 re f 1 w 40 730 m 570 730 l S Q\n'
  const chart = 'q 0.2 g 40 400 50 100 re 110 400 50 160 re 180 400 50 130 re f Q\n'
  const formula = 'q 2 w 80 450 m 85 455 l 90 430 l 100 470 l 140 470 l S Q\n'
  const original = pdfSample([
    { text: 'Reading', drawing: decoration },
    { text: 'Data', drawing: decoration + chart },
    { text: 'Math', drawing: decoration + formula }
  ])
  const { env, uploads } = captureCloud(['含图表', '含公式'])
  const { versionId: id } = await run(env, new File([original], '图文混排.pdf'), 'auto')
  assert.equal(uploads.length, 1)
  assert.deepEqual(await pageImages(uploads[0], 2, [1, 2]), await pageImages(original, 3, [2, 3]))
  assert.equal((await env.preview('A', id)).text, 'Reading\n含图表\n含公式')
})

test('正文出现成串替换符、私用字符或无效控制符时只替换受影响的页', async (t) => {
  useNodePdf(t)
  const broken = ['页眉\n�����', '\uE101\uE102\uE103', '\0\x01\x02']
  const original = pdfSample(['短标题', ...broken, '可读正文'])
  const { env, uploads } = captureCloud(['扫描内容甲', '扫描内容乙', '扫描内容丙'])
  const { versionId: id } = await run(env, new File([original], '乱码.pdf'), 'auto')
  assert.equal(uploads.length, 1)
  const { getDocument } = await import('./pdfjs-node.mjs')
  const task = getDocument({ data: uploads[0].slice() })
  try {
    const doc = await task.promise
    assert.equal(doc.numPages, 3)
    for (const [index, line] of broken.entries()) {
      const page = await doc.getPage(index + 1)
      const { items } = await page.getTextContent()
      assert.equal(items.map((item) => item.str).join(''), line.replace('\n', ''))
    }
  } finally {
    await task.destroy()
  }
  assert.equal((await env.preview('A', id)).text, '短标题\n扫描内容甲\n扫描内容乙\n扫描内容丙\n可读正文')
})

test('300 页 PDF 仅提交带代码截图的正文与扫描表格，检索分别命中原第 12、203 页', async (t) => {
  useNodePdf(t)
  const { rasterDrawing } = await import('./file-samples.mjs')
  const sheets = Array.from({ length: 300 }, (_, i) => 'privatePage' + (i + 1))
  sheets[11] = { text: 'Example', drawing: await rasterDrawing(codeScreenshot) }
  sheets[46] = {}
  sheets[202] = {
    drawing: await rasterDrawing(
      '40 450 300 100 re 40 500 m 340 500 l 250 450 m 250 550 l S ' +
        'BT /F1 14 Tf 60 520 Td (TableCaptureWord) Tj 210 0 Td (123) Tj ET'
    )
  }
  const original = pdfSample(sheets)
  const { env, uploads } = captureCloud(['Example\nCodeCaptureWord', 'TableCaptureWord'])
  const { versionId: id } = await run(env, new File([original], '扫描表格.pdf'), 'auto')
  assert.equal(uploads.length, 1)
  const expected = await pageImages(original, 300, [12, 203])
  assert.notEqual(expected[0], expected[1])
  assert.deepEqual(await pageImages(uploads[0], 2, [1, 2]), expected)
  const decoded = await decodedPdf(uploads[0])
  assert.match(decoded, /Example/)
  assert.doesNotMatch(decoded, /privatePage/)
  assert.deepEqual(env.objects.get('rag/' + env.versions.get(id).objectKey), original)
  assert.equal((await env.preview('A', id)).pages, 300)
  assert.equal((await env.preview('A', id, 12)).text, 'Example\nCodeCaptureWord')
  assert.equal((await env.preview('A', id, 47)).text, '')
  assert.equal((await env.preview('A', id, 300)).text, 'privatePage300')
  const code = await searchImported(env, id, 'CodeCaptureWord')
  assert.equal(code.selected[0].page, 12)
  assert.equal(code.selected[0].text, 'Example\nCodeCaptureWord')
  const result = await searchImported(env, id, 'TableCaptureWord')
  assert.equal(result.selected[0].page, 203)
  assert.equal(result.selected[0].text, 'TableCaptureWord')
})

test('主动选云端时不启动浏览器 PDF 解析，纯文字原件仅提交一次并按核实页数通知', async () => {
  const original = pdfSample(['first', 'second'])
  const { env, uploads } = captureCloud(['云端一', '云端二'])
  const file = new File([original], '指定云端.pdf')
  const stages = []
  const { versionId: id } = await importFile(
    { file, mode: 'cloud', target: { name: file.name, requestId: 'cloud', baseId: 'manuals' } },
    (stage) => stages.push(stage),
    mockRequests(env)
  )
  assert.deepEqual(uploads, [original])
  assert.ok(stages.some(({ stage, pages }) => stage === 'cloud' && pages?.total === 2 && pages.cloud === 2))
  assert.equal((await env.preview('A', id)).text, '云端一\n云端二')
})

// 包括残留的不可达对象。直接搜索压缩字节检查不到内容流、图片或附件里的标记。
async function decodedPdf(bytes) {
  const { default: createQpdf } = await import('@neslinesli93/qpdf-wasm')
  const qpdf = await createQpdf({ locateFile: (name, prefix) => prefix + name })
  qpdf.FS.writeFile('/sent.pdf', bytes)
  const previous = process.exitCode
  try {
    assert.equal(qpdf.callMain(['/sent.pdf', '--preserve-unreferenced', '--stream-data=uncompress', '/plain.pdf']), 0)
    return Buffer.from(qpdf.FS.readFile('/plain.pdf')).toString('latin1')
  } finally {
    process.exitCode = previous
  }
}

function sharedResourcesPdf(attachment, shared = '') {
  const stream = (data, params = '') => `<< /Length ${data.length} ${params} >>\nstream\n${data}\nendstream`
  const image = (data, mask = '') =>
    stream(
      data,
      `/Type /XObject /Subtype /Image /Width ${data.length} /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 ${mask}`
    )
  const watermark = 'BT /F1 14 Tf 36 700 Td (PrivateWatermark) Tj ET'
  const resources = shared === 'pattern' ? '/Pattern << /P1 13 0 R >>' : shared ? '/ExtGState << /GS1 14 0 R >>' : ''
  const drawing = shared === 'pattern' ? '/Pattern cs /P1 scn' : shared ? '/GS1 gs' : ''
  return pdfFromObjects([
    '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(private.txt) 10 0 R] >> >> >>',
    `<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> /XObject << /Used 8 0 R /Unused 9 0 R >> ${resources} >> >>`,
    '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>',
    `<< /Type /Page /Parent 2 0 R /Contents 6 0 R ${attachment} >>`,
    stream(`q ${drawing} 0 0 612 792 re f Q BT /F1 14 Tf 36 745 Td (PrivatePage) Tj ET /Unused Do`),
    stream('q 400 0 0 400 10 10 cm /Used Do Q BT /F1 14 Tf 36 745 Td (OnlyThisPage) Tj ET'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    image('UsedImage', '/SMask 12 0 R'),
    image('PrivateImage'),
    '<< /Type /Filespec /F (private.txt) /EF << /F 11 0 R >> >>',
    stream('PrivateAttachment', '/Type /EmbeddedFile'),
    image('AlphaMask'),
    stream(
      watermark,
      '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 612 792] /XStep 612 /YStep 792 /Resources << /Font << /F1 7 0 R >> >>'
    ),
    '<< /Type /ExtGState /SMask << /S /Alpha /G 15 0 R >> >>',
    stream(
      watermark,
      '/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Group << /S /Transparency /CS /DeviceGray >> /Resources << /Font << /F1 7 0 R >> >>'
    )
  ])
}

async function sendSecondPage(env, bytes) {
  const input = {
    name: '选页.pdf',
    baseId: 'manuals',
    requestId: 'selection',
    digest: hash('sha256', bytes),
    size: bytes.length,
    preparation: 'worker-cloud',
    pdfSelection: { pageCount: 2, pages: [2] }
  }
  const ticket = await env.api.authorize('A', input)
  env.objects.set(new URL(ticket.url).pathname.slice(1), bytes)
  return env.api.recognize('A', ticket.versionId)
}

test('选页包含关联文件或附件批注时停止，不能把附件发送给云端', async () => {
  for (const attachment of [
    '/AF [10 0 R]',
    '/Annots [<< /Type /Annot /Subtype /FileAttachment /Rect [0 0 1 1] /FS 10 0 R >>]'
  ]) {
    const { env, uploads } = captureCloud([])
    await assert.rejects(sendSecondPage(env, sharedResourcesPdf(attachment)), /附件/)
    assert.equal(uploads.length, 0)
  }
})

test('抽页后仍关联其他页面的图案或图形软遮罩，停止发送且不回退到整份原件', async () => {
  for (const shared of ['pattern', 'mask']) {
    const { env, uploads } = captureCloud([])
    await assert.rejects(sendSecondPage(env, sharedResourcesPdf('', shared)), /无法安全抽取/)
    assert.equal(uploads.length, 0)
  }
})

test('指定页保留所需字体、文字和图像，排除文档附件和其余页面使用的共享图像', async () => {
  const original = sharedResourcesPdf('')
  const { env, uploads } = captureCloud(['占位'])
  assert.deepEqual(await sendSecondPage(env, original), { status: 'pending', pageCount: 1 })
  assert.equal(uploads.length, 1)
  assert.deepEqual(await pageImages(uploads[0], 1, [1]), await pageImages(original, 2, [2]))
  const { readSample } = await import('./file-samples.mjs')
  assert.deepEqual(await readSample('抽取.pdf', uploads[0]), [{ page: 1, text: 'OnlyThisPage' }])
  const output = await decodedPdf(uploads[0])
  assert.match(output, /\/BaseFont \/Helvetica/)
  assert.match(output, /UsedImage/)
  assert.match(output, /AlphaMask/)
  assert.doesNotMatch(
    output,
    /\/Unused |PrivateImage|PrivatePage|PrivateAttachment|PrivateWatermark|\/EmbeddedFile|\/Filespec/
  )
})

test('自动 PDF 仅送识别的页面返回空串，保留本地正文和空页，合并整份都为空时终止替换', async (t) => {
  useNodePdf(t)
  const { env, uploads } = captureCloud([''])
  const name = '手册.pdf'
  const original = await run(env, new File([pdfSample(['LocalText', ''])], name), 'auto')
  assert.deepEqual(await env.preview('A', original.versionId, 2), { name, text: '', pages: 2 })
  assert.equal(original.totalChunks, 1)
  assert.equal((await searchImported(env, original.versionId, 'LocalText')).selected[0].page, 1)

  const file = new File([pdfSample([{}, ''])], name)
  const target = { name, baseId: 'manuals', documentId: original.documentId, requestId: 'empty' }
  await assert.rejects(
    importFile({ file, mode: 'auto', target }, () => {}, mockRequests(env)),
    /没有可建立索引的正文/
  )
  assert.equal(uploads.length, 2)
  assert.equal(env.copies.length, 1)
  const failed = env.docs.get(original.documentId).pendingVersionId
  const status = await env.api.status('A', failed)
  assert.equal(status.status, 'failed')
  assert.equal(status.canReplace, true)
  await assert.rejects(env.preview('A', failed), { status: 404 })
  assert.equal((await searchImported(env, original.versionId, 'LocalText')).selected[0].page, 1)
  assert.equal(env.calls.length, 1)
})

test('PDF 合并后只剩会被分片过滤的页脚，结束替换并保留旧版', async (t) => {
  useNodePdf(t)
  const { env, uploads } = captureCloud([''])
  const name = '手册.pdf'
  const previous = await run(env, new File([pdfSample(['OldContent'])], name), 'auto')
  const target = { name, documentId: previous.documentId, requestId: 'footer', baseId: 'manuals' }
  const file = new File([pdfSample(['第 1 页', ''])], name)
  await assert.rejects(
    importFile({ file, mode: 'auto', target }, () => {}, mockRequests(env)),
    /没有可建立索引的正文/
  )
  const failed = env.docs.get(previous.documentId).pendingVersionId
  const status = await env.api.status('A', failed)
  assert.equal(status.status, 'failed')
  assert.equal(status.canReplace, true)
  assert.equal((await searchImported(env, previous.versionId, 'OldContent')).selected[0].text, 'OldContent')
  assert.equal(uploads.length, 1)
})

test('PDF 仅在合并后超过 200 万字，停止分片并释放替换，保留超限原因', async (t) => {
  useNodePdf(t)
  const { env, uploads } = captureCloud(['A'.repeat(2_000_000)])
  const file = new File([pdfSample(['front', ''])], '超限.pdf')
  await assert.rejects(run(env, file, 'auto'), /超过 200 万字/)
  const [id] = env.versions.keys()
  const status = await env.api.status('A', id)
  assert.equal(status.status, 'failed')
  assert.equal(status.canReplace, true)
  assert.match(status.error, /超过 200 万字/)
  assert.equal(uploads.length, 1)
  assert.equal(env.copies.length, 0)
  assert.equal(env.calls.length, 0)
})

test('选页识别后原件复制失败，原请求补传时沿用已确认的正文，旧版在发布前仍可检索', async (t) => {
  useNodePdf(t)
  const { env, uploads } = captureCloud(['CloudText'])
  const name = '手册.pdf'
  const previous = await run(env, new File([pdfSample(['OldContent'])], name), 'auto')
  const bytes = pdfSample(['NewContent', ''])
  const input = {
    name,
    documentId: previous.documentId,
    baseId: 'manuals',
    requestId: 'replace',
    size: bytes.length,
    digest: hash('sha256', bytes),
    preparation: 'worker-cloud',
    pdfSelection: { pageCount: 2, pages: [2] }
  }
  const { versionId, url } = await env.api.authorize('A', input)
  env.objects.set(new URL(url).pathname.slice(1), bytes)
  const recognize = () => env.api.recognize('A', versionId)
  await recognize()
  const confirmed = await recognize()
  const plan = makePlan(
    name,
    [
      { page: 1, text: 'NewContent' },
      { page: 2, text: 'CloudText' }
    ],
    input.digest
  )
  const copy = env.files.copy
  env.files.copy = async () => {
    throw new Error('offline copy failure')
  }
  await assert.rejects(env.api.complete('A', versionId, plan), { status: 503 })
  env.files.copy = copy
  assert.equal((await env.api.status('A', versionId)).canReplace, true)
  assert.equal((await searchImported(env, previous.versionId, 'OldContent')).selected[0].text, 'OldContent')

  const retry = await env.api.authorize('A', input)
  assert.equal(retry.versionId, versionId)
  env.objects.set(new URL(retry.url).pathname.slice(1), bytes)
  assert.deepEqual(await recognize(), confirmed)
  assert.equal(uploads.length, 1)
  await env.api.complete('A', versionId, plan)
  assert.equal((await env.api.processVersion('A', versionId, 0)).status, 'ready')
  assert.equal((await env.preview('A', versionId)).text, 'NewContent\nCloudText')
})

test('单页读取失败时仅发异常页，按返回的部分文字整页替换并保留后续内容', async (t) => {
  useNodePdf(t)
  const original = pdfSample(['first', { text: 'local', drawing: '/Missing Do' }, 'last'])
  const file = new File([original], '异常页.pdf')
  const { env, uploads } = captureCloud(['partial'])
  const { versionId } = await run(env, file, 'auto')
  assert.equal(uploads.length, 1)
  assert.deepEqual(await pageImages(uploads[0], 1, [1]), await pageImages(original, 3, [2]))
  assert.equal((await env.preview('A', versionId)).text, 'first\npartial\nlast')
  assert.equal((await searchImported(env, versionId, 'partial')).selected[0].page, 2)
})

test('交叉引用表损坏时无法安全抽取指定页，停止且不发送原件', async (t) => {
  useNodePdf(t)
  const raw = new TextDecoder().decode(pdfSample(['first', '', 'last']))
  const file = new File([raw.replace(/startxref\n\d+/, 'startxref\n1')], '交叉引用损坏.pdf')
  const { env, uploads } = captureCloud(['partial'])
  await assert.rejects(run(env, file, 'auto'), /无法安全抽取/)
  assert.equal(uploads.length, 0)
  assert.equal(env.calls.length, 0)
})

test('按原页逐一校验云端结果，拒绝改字、全文不变的移行和跨页分片', async (t) => {
  useNodePdf(t)
  const file = new File([pdfSample(['first', '', 'last'])], '选页.pdf')
  const target = { name: file.name, requestId: 'move', baseId: 'manuals' }
  async function attempt(change, reason) {
    const { env, uploads } = captureCloud(['cloud\nlastLine'])
    const request = mockRequests(env)
    const tamper = async (url, init) => {
      if (!url.endsWith('/complete')) return request(url, init)
      const plan = JSON.parse(await init.body.text())
      assert.deepEqual(
        plan.sections.map(({ text }) => text),
        ['first', 'cloud\nlastLine', 'last']
      )
      return request(url, { ...init, body: JSON.stringify(change(plan)) })
    }
    await assert.rejects(
      importFile({ file, mode: 'auto', target }, () => {}, tamper),
      reason
    )
    assert.equal(uploads.length, 1)
    assert.equal(env.calls.length, 0)
  }
  await Promise.all([
    attempt((plan) => {
      plan.sections[1].text = 'other\nlastLine'
      return plan
    }, /云端解析结果与分片不匹配/),
    attempt(({ sections, digest }) => {
      sections[1].text = 'cloud'
      sections[2].text = 'lastLine\nlast'
      return makePlan(file.name, sections, digest)
    }, /云端解析结果与分片不匹配/),
    attempt((plan) => {
      plan.spans[1][1] += 2
      return plan
    }, /文档分片与原文不符/)
  ])
})
