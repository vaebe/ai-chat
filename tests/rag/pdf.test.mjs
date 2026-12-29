import './offline.mjs'
import { hash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { useNodePdf } from './pdfjs-node.mjs'
import { fixture } from './import-fixtures.mjs'
import { bookSample, pdfSample, readSample } from './file-samples.mjs'

const { preparePdf } = await import('@/app/ai/knowledge/import/browser-pdf')
const { cloudPdf, llamaParse } = await import('@/app/ai/knowledge/import/server/cloud')
const { pdfPages } = await import('@/app/ai/knowledge/import/pdf')
const { makePlan } = await import('@/app/ai/knowledge/import/split')
const { validateUpload } = await import('@/app/ai/knowledge/import/formats')
const { pdfBytes, fileBytes } = await import('@/app/ai/knowledge/import/limits')

const bytes = pdfSample(['中文手册', ''])
const file = new File([bytes], '手册.pdf', { type: 'application/pdf' })
const input = { name: file.name, baseId: 'manuals', requestId: 'first', size: file.size, digest: hash('sha256', bytes) }
const pages = [
  { page: 1, text: '中文手册' },
  { page: 2, text: '' }
]
test('主动选择云端跳过本地提取', async () => {
  assert.deepEqual(await preparePdf(file, 'cloud', { parse: assert.fail }), { parser: 'cloud' })
})

test('自动 PDF 只把无文字层的扫描页列为待识别，保留前后页和原页数', async (t) => {
  useNodePdf(t)
  const bytes = pdfSample(['第一页', '', '第三页'])
  const result = await preparePdf(new File([bytes], '扫描.pdf'), 'auto')
  assert.equal(result.pageCount, 3)
  assert.deepEqual(result.pages, [
    { page: 1, text: '第一页' },
    { page: 2, text: '' },
    { page: 3, text: '第三页' }
  ])
  assert.deepEqual(
    result.needsRecognition.map(({ page }) => page),
    [2]
  )
  assert.match(result.needsRecognition[0].reason, /无.*文字|未.*文字/)
})

test('插件输出拒绝缺页、乱序、伪造位置、无效字符和超限内容', () => {
  for (const bad of [[], [pages[1]], [pages[0], pages[0]], [{ page: 1, text: 'a\0b' }], [{ page: 1, text: 42 }]])
    assert.throws(() => pdfPages(bad), { status: 400 })
  assert.throws(() => pdfPages(pages, 3), /缺页/)
  assert.throws(() => pdfPages([{ page: 1, text: '字'.repeat(2000001) }]), { status: 413 })
  assert.throws(() => pdfPages(Array(2001).fill(pages[0])), { status: 413 })
  assert.deepEqual(pdfPages([{ ...pages[0], headingPath: '非法标题' }]), [pages[0]])
})

async function authorize(env, preparation = 'worker-cloud') {
  const { versionId: id, url } = await env.api.authorize('A', { ...input, preparation })
  if (url) env.objects.set(new URL(url).pathname.slice(1), bytes)
  return id
}
test('浏览器提交已绑定原件的分片，发布后从分页缓存读取', async () => {
  const env = fixture()
  const id = await authorize(env, 'worker')
  const plan = makePlan(input.name, pages, input.digest)
  await env.api.complete('A', id, plan)
  assert.equal((await env.api.processVersion('A', id, 0)).status, 'ready')
  env.objects.clear()
  assert.equal((await env.preview('A', id)).text, '中文手册\n')
  await assert.rejects(env.preview('B', id), { status: 404 })
  assert.equal(await authorize(env, 'worker'), id)
  assert.equal(env.calls.length, 1)
})
test('拒绝未启用云端、错误摘要和替换云端识别正文', async () => {
  const env = fixture()
  await assert.rejects(authorize(env), { status: 424 })
  const id = await authorize(env, 'worker')
  await assert.rejects(env.api.complete('A', id, makePlan(input.name, pages, 'bad')), { status: 400 })
  const cloud = fixture({ cloud: { id: 'test', parse: async () => ({ status: 'ready', pages }) } })
  const cid = await authorize(cloud)
  await cloud.api.recognize('A', cid)
  const forged = makePlan(input.name, [{ page: 1, text: '伪造' }, pages[1]], input.digest)
  await assert.rejects(cloud.api.complete('A', cid, forged), /不匹配/)
  assert.equal(cloud.chunks.size, 0)
})

test('云端上传中断并过期后，重新上传同一原件可以使用新来源或同来源的新 Key，已提交的任务不换源', async () => {
  for (const source of ['personal', 'site']) {
    const calls = []
    const options = { cloud: llamaParse('offline-old', assert.fail) }
    const { api, objects, tick } = fixture(options)
    const original = { ...input, preparation: 'worker-cloud' }
    const first = await api.authorize('A', original)
    tick(31 * 60_000)
    assert.equal((await api.status('A', first.versionId)).canReplace, true)
    options.cloud = llamaParse(
      'offline-new',
      async (_, init) => {
        calls.push(init.method)
        return Response.json({ id: 'submitted' })
      },
      source
    )
    const retry = { ...original, documentId: first.documentId, requestId: 'retry', cloudSource: source }
    const next = await api.authorize('A', retry)
    assert.notEqual(next.versionId, first.versionId)
    objects.set(new URL(next.url).pathname.slice(1), bytes)
    assert.equal((await api.recognize('A', next.versionId)).status, 'pending')
    tick(31 * 60_000)
    const other = source === 'personal' ? 'site' : 'personal'
    options.cloud = llamaParse('offline-other', assert.fail, other)
    await assert.rejects(api.authorize('A', { ...retry, requestId: 'third', cloudSource: other }), { status: 409 })
    assert.deepEqual(calls, ['POST'])
  }
})

test('一次查询取回正文和实际点数，明确零与缺失或异常用量分开处理', async () => {
  for (const [usage, credits] of [
    [{ credits: 9 }, 9],
    [{ credits: 0 }, 0],
    [undefined, null],
    [null, null],
    [{ credits: null }, null],
    [{ credits: '9' }, null],
    [{ credits: -1 }, null]
  ]) {
    const urls = []
    const cloud = llamaParse('offline', async (url) => {
      urls.push(url)
      return Response.json({
        job: { id: 'scan', status: 'COMPLETED', usage },
        markdown: { pages: [{ page_number: 1, success: true, markdown: '正文' }] }
      })
    })
    const result = await cloud.parse({ jobId: 'scan' })
    assert.deepEqual(result, { status: 'ready', pages: [{ page: 1, text: '正文' }], credits })
    assert.deepEqual(urls, ['https://api.cloud.llamaindex.ai/api/v2/parse/scan?expand=markdown,usage'])
  }
})

test('LlamaParse 只提交一次原件，运行中复用任务，完成后保存页码和正文', async () => {
  const calls = []
  const cloud = llamaParse('test-key', async (url, init) => {
    calls.push(init.method)
    assert.equal(init.headers.Authorization, 'Bearer test-key')
    if (init.method === 'POST') {
      assert.equal(url, 'https://api.cloud.llamaindex.ai/api/v2/parse/upload')
      assert.equal(init.body.get('file').name, 'document.pdf')
      assert.equal(hash('sha256', new Uint8Array(await init.body.get('file').arrayBuffer())), input.digest)
      const config = JSON.parse(init.body.get('configuration'))
      assert.equal(config.page_ranges.max_pages, 2)
      assert.equal(config.tier, 'cost_effective')
      return Response.json({ id: 'job', status: 'PENDING' })
    }
    assert.equal(url, 'https://api.cloud.llamaindex.ai/api/v2/parse/job?expand=markdown,usage')
    if (calls.length === 2) return Response.json({ job: { id: 'job', status: 'RUNNING' } })
    return Response.json({
      job: { id: 'job', status: 'COMPLETED', usage: { credits: 9 } },
      markdown: {
        pages: [
          { page_number: 1, success: true, markdown: '中文手册' },
          { page_number: 2, success: true, markdown: '扫描识别' }
        ]
      }
    })
  })
  const env = fixture({ cloud })
  const id = await authorize(env)
  const read = () => env.api.recognize('A', id)
  assert.deepEqual(await read(), { status: 'pending', pageCount: 2 })
  assert.equal(env.pdfRows.get(id).pageCount, 2)
  assert.deepEqual(await read(), { status: 'pending', pageCount: 2 })
  const result = await read()
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.usage, { source: 'site', credits: 9 })
  // 浏览器未收到成功响应，再次轮询应取回已暂存的结果，不能重发或泄露给其他账号。
  await assert.rejects(env.api.recognize('B', id), { status: 404 })
  assert.deepEqual(await read(), result)
  await env.api.complete('A', id, makePlan(input.name, result.pages, input.digest))
  assert.equal((await env.api.processVersion('A', id, 0)).status, 'ready')
  assert.equal((await env.preview('A', id)).text, '中文手册\n扫描识别')
  assert.equal((await env.preview('A', id, 1)).text, '中文手册')
  assert.equal((await env.preview('A', id, 2)).text, '扫描识别')
  await assert.rejects(env.preview('A', id, 3), { status: 409 })
  assert.equal(env.calls.length, 1)
  assert.equal(env.chunks.get(id)[1].page, 2)
  assert.deepEqual(calls, ['POST', 'GET', 'GET'])
  assert.equal(env.reads.length, 2)
})

test('并发轮询中，迟到的运行中、不同正文和失败响应都不能覆盖已确认结果', async () => {
  const completed = (markdown) =>
    Response.json({
      job: { id: 'paid', status: 'COMPLETED' },
      markdown: { pages: [1, 2].map((page_number) => ({ page_number, success: true, markdown })) }
    })
  for (const delayed of [
    Response.json({ job: { id: 'paid', status: 'RUNNING' } }),
    completed('过时结果'),
    Response.json({ job: { id: 'paid', status: 'FAILED' } })
  ]) {
    const started = Promise.withResolvers()
    const release = Promise.withResolvers()
    const calls = []
    const cloud = llamaParse('offline', async (url, init) => {
      calls.push(init.method)
      if (init.method === 'POST') return Response.json({ id: 'paid' })
      assert.ok(url.endsWith('/parse/paid?expand=markdown,usage'))
      if (calls.length === 2) {
        started.resolve()
        await release.promise
        return delayed
      }
      return completed('确认正文')
    })
    const env = fixture({ cloud })
    const id = await authorize(env)
    const poll = () => env.api.recognize('A', id)
    await poll()
    const late = poll()
    await started.promise
    const ready = await poll()
    release.resolve()
    assert.deepEqual(await late, ready)
    assert.deepEqual(await poll(), ready)
    assert.deepEqual(calls, ['POST', 'GET', 'GET'])
    await env.api.complete('A', id, makePlan(input.name, ready.pages, input.digest))
    await env.api.processVersion('A', id, 0)
    assert.equal((await env.preview('A', id)).text, '确认正文\n确认正文')
  }
})

test('云端轮询遇到限流立即停止，不再次上传原件', async () => {
  const calls = []
  const cloud = llamaParse('test-key', async (_, init) => {
    calls.push(init.method)
    if (init.method === 'POST') return Response.json({ id: 'job', status: 'PENDING' })
    return new Response(null, { status: 429 })
  })
  const env = fixture({ cloud })
  const id = await authorize(env)
  await env.api.recognize('A', id)
  await assert.rejects(env.api.recognize('A', id), { status: 429 })
  await assert.rejects(env.api.recognize('A', id), { status: 409 })
  assert.deepEqual(calls, ['POST', 'GET'])
  assert.equal(env.chunks.size, 0)
})

test('配置密钥即可启用云端识别，空密钥不启用', async (t) => {
  t.mock.property(process, 'env', { ...process.env, LLAMA_CLOUD_API_KEY: '  ' })
  assert.equal(await cloudPdf('A', 'site'), undefined)
  process.env.LLAMA_CLOUD_API_KEY = 'test'
  assert.equal((await cloudPdf('A', 'site')).id, 'llamaparse')
})

test('提交失败区分供应商余额、鉴权、限流和不确定结果，不重复发送', async () => {
  for (const [status, reason] of [
    [402, /额度不足/],
    [401, /鉴权/],
    [403, /鉴权/],
    [429, /限流/],
    [503, /重复扣费/],
    [0, /网络.*重复扣费/]
  ]) {
    let calls = 0
    const cloud = llamaParse('key', async () => {
      calls++
      if (!status) throw new Error('timeout')
      return new Response('secret', { status })
    })
    const env = fixture({ cloud })
    const id = await authorize(env)
    await assert.rejects(env.api.recognize('A', id), reason)
    const result = await env.api.status('A', id)
    assert.equal(result.status, 'failed')
    assert.doesNotMatch(result.error, /secret/)
    env.tick(90000)
    await assert.rejects(env.api.recognize('A', id), { status: 409 })
    await assert.rejects(authorize(env), { status: 409, message: result.error })
    assert.equal((await env.api.status('A', id)).canReplace, true)
    assert.equal(calls, 1)
    await assert.rejects(authorize(env, 'worker'), { status: 409 })
  }
})

test('云端查询发生网络错误或超时，提示具体原因且不暴露错误原文，不重复提交', async () => {
  for (const [error, reason] of [
    [new Error('secret'), /网络/],
    [new DOMException('secret', 'TimeoutError'), /超时/]
  ]) {
    const calls = []
    const cloud = llamaParse('offline', async (_, init) => {
      calls.push(init.method)
      if (init.method === 'POST') return Response.json({ id: 'job' })
      throw error
    })
    const env = fixture({ cloud })
    const id = await authorize(env)
    await env.api.recognize('A', id)
    await assert.rejects(env.api.recognize('A', id), reason)
    assert.doesNotMatch((await env.api.status('A', id)).error, /secret/)
    await assert.rejects(env.api.recognize('A', id), { status: 409 })
    assert.deepEqual(calls, ['POST', 'GET'])
  }
})

test('云端插件拒绝失败页、错误任务、失败和取消状态，服务异常不暴露供应商原文', async () => {
  for (const payload of [
    { job: { id: 'other', status: 'RUNNING' } },
    { job: { id: 'x', status: 'FAILED', error_message: 'secret' } },
    { job: { id: 'x', status: 'CANCELLED' } },
    {
      job: { id: 'x', status: 'COMPLETED' },
      markdown: { pages: [{ success: false, page_number: 1, error: 'secret' }] }
    }
  ]) {
    const cloud = llamaParse('key', async () => Response.json(payload))
    await assert.rejects(cloud.parse({ jobId: 'x' }), (e) => e.status >= 400 && !e.message.includes('secret'))
  }
})

test('识别协议错误或任务失败时终止替换，旧版仍可读取，错误不透传供应商正文', async () => {
  const one = { page_number: 1, success: true, markdown: 'secret' }
  const two = { ...one, page_number: 2 }
  const completed = (...pages) => Response.json({ job: { id: 'x', status: 'COMPLETED' }, markdown: { pages } })
  for (const response of [
    new Response('secret'),
    completed(one),
    completed(one, one),
    completed(two, one),
    completed(one, { ...two, page_number: 3 }),
    completed(one, { ...two, markdown: undefined }),
    completed(one, { ...two, markdown: 42 }),
    completed(one, { ...two, markdown: '\uD800' }),
    completed(one, { ...two, markdown: 'secret\0' }),
    completed(one, { ...two, success: undefined }),
    completed(one, { ...two, success: false }),
    Response.json({ job: { id: 'x', status: 'FAILED' } }),
    new Response(null, { status: 402 })
  ]) {
    const calls = []
    const cloud = llamaParse('offline', async (url, init) => {
      calls.push(init.method)
      if (init.method === 'POST') return Response.json({ id: 'x' })
      assert.ok(url.endsWith('/parse/x?expand=markdown,usage'))
      return response
    })
    const env = fixture({ cloud })
    const previous = await authorize(env, 'worker')
    const { documentId } = await env.api.complete('A', previous, makePlan(input.name, pages, input.digest))
    await env.api.processVersion('A', previous, 0)
    const ticket = await env.api.authorize('A', { ...input, documentId, requestId: 'new', preparation: 'worker-cloud' })
    env.objects.set(new URL(ticket.url).pathname.slice(1), bytes)
    const id = ticket.versionId
    await env.api.recognize('A', id)
    await assert.rejects(env.api.recognize('A', id), /解析|PDF|额度/)
    const status = await env.api.status('A', id)
    assert.equal(status.status, 'failed')
    assert.doesNotMatch(status.error, /secret/)
    await assert.rejects(env.preview('A', id), { status: 404 })
    assert.equal((await env.preview('A', previous, 1)).text, '中文手册')
    assert.deepEqual(calls, ['POST', 'GET'])
    assert.equal(env.calls.length, 1)
  }
})

test('PDF 合并统计多页文字，扩展汉字按一个字计入 200 万上限', () => {
  const pages = [
    { page: 1, text: '字'.repeat(1_999_999) },
    { page: 2, text: '𠀀' }
  ]
  assert.equal(pdfPages(pages).length, 2)
  pages[1].text += '字'
  assert.throws(() => pdfPages(pages), { status: 413 })
})

test('并发识别不会让正在等待任务号的版本失败，也不重复提交', async () => {
  const started = Promise.withResolvers(),
    response = Promise.withResolvers()
  let calls = 0
  const env = fixture({
    cloud: {
      id: 'test',
      parse: async (request) => {
        if (request.jobId) {
          assert.equal(request.jobId, 'paid-job')
          return { status: 'ready', pages }
        }
        calls++
        started.resolve()
        return response.promise
      }
    }
  })
  const id = await authorize(env)
  const first = env.api.recognize('A', id)
  await started.promise
  await assert.rejects(env.api.recognize('A', id), { status: 409 })
  response.resolve({ status: 'pending', jobId: 'paid-job' })
  assert.equal((await first).status, 'pending')
  assert.equal(env.pdfRows.get(id).jobId, 'paid-job')
  assert.equal((await env.api.recognize('A', id)).status, 'ready')
  assert.equal(calls, 1)
})

async function upload(env, bytes, cloud = false) {
  const name = '手册.pdf'
  const digest = hash('sha256', bytes)
  const { versionId: id, url } = await env.api.authorize('A', {
    name,
    baseId: 'manuals',
    requestId: 'book',
    digest,
    size: bytes.length,
    preparation: cloud ? 'worker-cloud' : 'worker'
  })
  env.objects.set(new URL(url).pathname.slice(1), bytes)
  let pages
  if (cloud) {
    assert.deepEqual(await env.api.recognize('A', id), { status: 'pending', pageCount: 500 })
    pages = (await env.api.recognize('A', id)).pages
  } else pages = await readSample(name, bytes)
  const plan = makePlan(name, pages, digest)
  const raw = Buffer.from(JSON.stringify(plan))
  const planFile = { size: raw.length, digest: hash('sha256', raw) }
  const signed = await env.api.signPlan('A', id, planFile)
  env.objects.set(new URL(signed.url).pathname.slice(1), raw)
  await env.api.complete('A', id, { planFile })
  return id
}
async function finish(env, id) {
  const version = env.versions.get(id)
  for (let offset = version.completedChunks; offset < version.totalChunks; offset += 16)
    await env.api.processVersion('A', id, offset)
  assert.equal(env.versions.get(id).status, 'ready')
}

test('500 页中文图文 PDF 分批建索引，重复请求与跨账号预览受限', async (t) => {
  const bytes = bookSample()
  assert.ok(bytes.length > fileBytes)
  const env = fixture()
  const id = await upload(env, bytes)
  await env.api.processVersion('A', id, 0)
  assert.equal(env.versions.get(id).completedChunks, 16)
  await env.api.processVersion('A', id, 0)
  assert.equal(env.calls.length, 1)
  await finish(env, id)
  assert.equal(env.versions.get(id).status, 'ready')
  const chunks = env.chunks.get(id)
  assert.equal(chunks[0].page, 1)
  assert.equal(chunks.at(-1).page, 500)
  assert.equal(new Set(chunks.map((c) => c.page)).size, 500)
  const full = await env.preview('A', id)
  assert.ok(full.text.length > 500_000)
  for (const n of [1, 250, 500]) {
    const page = await env.preview('A', id, n)
    assert.equal(page.pages, 500)
    assert.ok(page.text.startsWith('手册章节编号' + n))
  }
  for (const c of chunks) assert.equal(full.text.slice(c.startOffset, c.endOffset), c.text)
  await assert.rejects(env.preview('B', id, 500), { status: 404 })
  assert.equal(env.calls.length, Math.ceil(chunks.length / 16))
  t.diagnostic(
    JSON.stringify({ bytes: bytes.length, chars: full.text.length, chunks: chunks.length, batches: env.calls.length })
  )
})

test('PDF 独立大小边界，DOCX 上限保持不变，长文本分批处理', () => {
  assert.equal(validateUpload('book.PDF', pdfBytes).maxBytes, pdfBytes)
  assert.throws(() => validateUpload('book.pdf', pdfBytes + 1), { status: 413 })
  assert.throws(() => validateUpload('file.docx', fileBytes + 1), { status: 413 })
  assert.ok(validateUpload('file.txt', 128 * 1024 + 1).maxBytes > 128 * 1024)
})

test('500 页扫描件等待云端任务，完成后不重发原件，保留空页和第 500 页位置', async () => {
  let uploads = 0
  const cloud = {
    id: 'test',
    async parse(input) {
      if (input.bytes) {
        uploads++
        assert.equal(input.pageCount, 500)
        return { status: 'pending', jobId: 'scan' }
      }
      assert.equal(input.jobId, 'scan')
      return {
        status: 'ready',
        pages: Array.from({ length: 500 }, (_, i) => ({ page: i + 1, text: i === 249 ? '' : '扫描页' + (i + 1) }))
      }
    }
  }
  const env = fixture({ cloud })
  const id = await upload(env, pdfSample(Array(500).fill('')), true)
  await finish(env, id)
  assert.equal(env.pdfRows.get(id).pageCount, 500)
  assert.equal((await env.preview('A', id, 250)).text, '')
  assert.equal((await env.preview('A', id, 500)).text, '扫描页500')
  assert.equal(uploads, 1)
})

test('自动 PDF 单页读取失败时标出原因并继续提取后续页', async (t) => {
  useNodePdf(t)
  // 页树正常，第二页引用了缺失的 XObject，PDF.js 会在读取该页内容流时抛错。
  const bytes = pdfSample(['first', { drawing: '/Missing Do' }, 'third'])
  const result = await preparePdf(new File([bytes], '内容流异常.pdf'), 'auto')
  assert.equal(result.pageCount, 3)
  assert.deepEqual(
    result.pages.map(({ text }) => text),
    ['first', '', 'third']
  )
  assert.deepEqual(
    result.needsRecognition.map(({ page }) => page),
    [2]
  )
  assert.match(result.needsRecognition[0].reason, /读取失败/)
})

test('自动 PDF 只有图形状态更新、没有绘制内容的插页也保留为空白', async (t) => {
  useNodePdf(t)
  const bytes = pdfSample(['first', { drawing: 'q 1 0 0 1 30 30 cm Q' }, 'last'])
  const result = await preparePdf(new File([bytes], '插页.pdf'), 'auto')
  assert.deepEqual(result.needsRecognition, [])
  assert.deepEqual(result.pages[1], { page: 2, text: '' })
})
