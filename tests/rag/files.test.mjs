import './offline.mjs'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { test } from 'node:test'
import { Files } from 'files-sdk'
import { neon } from 'files-sdk/neon'
import { fixture } from './import-fixtures.mjs'
import { readSample, pdfSample, docxSample } from './file-samples.mjs'

const { signUpload } = await import('@/lib/object-storage')
const { pdfBytes, fileBytes } = await import('@/app/ai/knowledge/import/limits')
const { sourceText, splitDocument, makePlan } = await import('@/app/ai/knowledge/import/split')
const { validatePlan } = await import('@/app/ai/knowledge/import/server/validate-plan')
const { progress } = await import('@/app/ai/knowledge/server/versions')

test('PDF 和 DOCX 只在请求时处理，分批入库无需重复解析', async () => {
  for (const [name, bytes] of [
    ['手册.pdf', pdfSample()],
    ['手册.docx', docxSample()]
  ]) {
    const env = fixture()
    const { plan, id } = await upload(env, bytes, name)
    await env.api.complete('A', id, plan)
    await assert.rejects(env.api.processVersion('B', id, 0), { status: 404 })
    assert.ok(env.versions.get(id).totalChunks > 0)
    const reads = env.reads.length
    assert.equal((await env.api.processVersion('A', id, 0)).status, 'ready')
    assert.equal(env.reads.length, reads)
    assert.equal(env.calls.length, 1)
  }
})

test('真实 PDF 页码与 DOCX 标题和段落定位，预览偏移指向同一处原文', async () => {
  const pdf = await readSample('manual.pdf', pdfSample())
  assert.deepEqual(pdf, [
    { page: 1, text: 'First page' },
    { page: 2, text: 'Second page' }
  ])
  assert.deepEqual(await readSample('手册.pdf', pdfSample(['中文手册', '第二页'])), [
    { page: 1, text: '中文手册' },
    { page: 2, text: '第二页' }
  ])
  const docx = await readSample('说明.docx', docxSample())
  assert.deepEqual(docx[2], { headingPath: '使用手册 › 检索规则', paragraph: 3, text: '最多返回六条结果。' })
  for (const sections of [pdf, docx]) {
    const text = sourceText(sections)
    const chunks = splitDocument('文件', sections)
    for (const c of chunks) assert.equal(text.slice(c.startOffset, c.endOffset), c.text)
    assert.equal(chunks.at(-1).paragraph ?? chunks.at(-1).page, sections.length)
  }
})

test('扫描件、损坏文件、加密 Office、宏及大小超限均拒绝', async () => {
  await assert.rejects(readSample('scan.pdf', pdfSample([''])), /扫描件/)
  await assert.rejects(readSample('bad.pdf', Buffer.from('%PDF-1.7\nbroken')), /损坏/)
  await assert.rejects(readSample('bad.docx', Buffer.from('PK')), /损坏/)
  await assert.rejects(readSample('password.docx', Uint8Array.of(208, 207, 17, 224)), /加密/)
  await assert.rejects(readSample('large.pdf', { byteLength: pdfBytes + 1 }), { status: 413 })
  await assert.rejects(readSample('large.docx', docxSample(['a'.repeat(2_000_001)])), { status: 413 })
  await assert.rejects(
    readSample('macro.docx', docxSample(undefined, { 'word/vbaProject.bin': Uint8Array.of(0) })),
    /宏/
  )
})

test('Word 中文数字样式与空段落保留原来的段落编号，外部实体声明被拒绝', async () => {
  const namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const styles = Buffer.from(`<w:styles xmlns:w="${namespace}"><w:style w:styleId="42">
    <w:name w:val="标题 1"/></w:style></w:styles>`)
  const main = Buffer.from(`<w:document xmlns:w="${namespace}"><w:body>
    <w:p><w:pPr><w:pStyle w:val="42"/></w:pPr><w:r><w:t>课程</w:t></w:r></w:p>
    <w:p/><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:body></w:document>`)
  const bytes = docxSample([], { 'word/styles.xml': styles, 'word/document.xml': main })
  const sections = await readSample('课程.docx', bytes)
  assert.deepEqual(sections.at(-1), { text: '正文', paragraph: 3, headingPath: '课程' })
  const invalid = Buffer.concat([Buffer.from('<!DOCTYPE document SYSTEM "https://offline.invalid/">'), main])
  await assert.rejects(readSample('课程.docx', docxSample([], { 'word/document.xml': invalid })), /损坏/)
})

test('同名对象签名只使用已选存储桶，绑定长度、类型、校验和与业务有效期', async (t) => {
  for (const [bucket, ttl] of [
    ['uploads', 300],
    ['rag', 1800]
  ]) {
    const files = new Files({
      adapter: neon({
        bucket,
        endpoint: 'https://offline.invalid',
        region: 'test',
        accessKeyId: 'test',
        secretAccessKey: 'test'
      })
    })
    t.after(() => files.raw.destroy())
    const ticket = await signUpload(files, {
      key: 'staging/id',
      size: 456,
      contentType: 'application/pdf',
      digest: hash('sha256', 'file'),
      expiresIn: ttl
    })
    const url = new URL(ticket.url)
    assert.equal(url.pathname, '/' + bucket + '/staging/id')
    assert.equal(url.searchParams.get('X-Amz-Expires'), String(ttl))
    assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host;x-amz-checksum-sha256')
    assert.equal(ticket.headers['Content-Type'], 'application/pdf')
    assert.equal(ticket.headers['x-amz-checksum-sha256'], hash('sha256', 'file', 'base64'))
  }
})

async function upload(env, bytes, name = '说明.docx') {
  const input = {
    preparation: 'worker',
    name,
    requestId: 'upload',
    baseId: 'manuals',
    size: bytes.length,
    digest: hash('sha256', bytes)
  }
  const ticket = await env.api.authorize('A', input)
  assert.equal(ticket.maxBytes, /\.pdf$/i.test(name) ? pdfBytes : fileBytes)
  const path = new URL(ticket.url).pathname.slice(1)
  env.objects.set(path, bytes)
  const plan = name === 'fake.pdf' ? undefined : makePlan(name, await readSample(name, bytes), input.digest)
  return { path, input, plan, id: ticket.versionId, doc: ticket.documentId }
}

test('临时直传按账号、实际内容与类型确认，拒绝过期、错位及伪装文件', async () => {
  const env = fixture()
  const bytes = docxSample()
  const { plan, id, path, input } = await upload(env, bytes)
  await assert.rejects(env.api.complete('B', id, plan), { status: 404 })
  assert.equal(env.reads.length, 0)
  assert.equal(env.copies.length, 0)
  await assert.rejects(env.api.authorize('A', { ...input, name: 'test.pdf' }), { status: 409 })
  await assert.rejects(env.api.authorize('A', { ...input, size: fileBytes + 1 }), { status: 413 })
  env.objects.set(path, bytes.slice(1))
  await assert.rejects(env.api.complete('A', id, plan), { status: 400 })
  env.objects.set(path, new Uint8Array(bytes.length))
  await assert.rejects(env.api.complete('A', id, plan), { status: 400 })
  env.tick(24 * 60 * 60_000)
  await assert.rejects(env.api.complete('A', id, plan), { status: 404 })
  const wrong = fixture()
  const disguised = await upload(wrong, bytes, 'fake.pdf')
  await assert.rejects(wrong.api.complete('A', disguised.id), /扩展名/)
})

test('复制失败或副本校验失败不发布，不回退到服务端重传，重试仍可使用同一版本', async () => {
  const options = { failCopy: true }
  const env = fixture(options)
  const bytes = docxSample()
  const { plan, id, input, path } = await upload(env, bytes)
  const objectKey = env.versions.get(id).objectKey
  await assert.rejects(env.api.complete('A', id, plan), { status: 503 })
  assert.equal(env.reads.length, 0)
  options.failCopy = false
  const copy = env.files.copy
  env.files.copy = async (from, to) => {
    await copy(from, to)
    env.objects.set('rag/' + to, new Uint8Array(bytes.length))
  }
  await assert.rejects(env.api.complete('A', id, plan), /校验失败/)
  assert.equal(env.versions.get(id).objectKey, objectKey)
  assert.equal(env.versions.get(id).uploaded, false)
  assert.equal(env.calls.length, 0)
  await assert.rejects(env.preview('A', id), { status: 404 })
  await assert.rejects(env.api.processVersion('A', id, 0), { status: 409 })

  env.files.copy = async (from, to) => {
    await copy(from, to)
    env.objects.set(path, new Uint8Array(bytes.length))
  }
  assert.equal((await env.api.authorize('A', input)).versionId, id)
  assert.equal((await env.api.complete('A', id, plan)).versionId, id)
  assert.equal(new Set(env.copies.map((c) => c.to)).size, 3)
  assert.equal(env.versions.get(id).objectKey, env.copies[2].to)
  assert.deepEqual(
    env.reads,
    env.copies.slice(1).map((c) => c.to)
  )
})

test('旧复制在租约过期后才完成，不能覆盖已确认、已发布的新副本', async () => {
  const env = fixture()
  const { plan, id, path } = await upload(env, docxSample(['有效正文']))
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const copy = env.files.copy
  env.files.copy = async (...args) => {
    env.files.copy = copy
    started.resolve()
    await resume.promise
    await copy(...args)
  }
  const old = env.api.complete('A', id, plan)
  await started.promise
  env.tick(241_000)
  assert.equal((await env.api.complete('A', id, plan)).versionId, id)
  await env.api.processVersion('A', id, 0)
  const key = env.versions.get(id).objectKey
  env.objects.set(path, docxSample(['迟到的副本']))
  resume.resolve()
  await assert.rejects(old, { status: 409 })
  assert.equal(env.copies[0].to, key)
  assert.notEqual(env.copies[1].to, key)
  assert.equal(env.versions.get(id).objectKey, key)
  assert.equal((await env.preview('A', id)).text, '有效正文')
})

test('短时授权到期后不再读取临时文件，重新授权沿用预留版本，并发确认只落一次', async () => {
  const env = fixture()
  const { plan, id, input } = await upload(env, docxSample())
  env.tick(300_001)
  await assert.rejects(env.api.complete('A', id, plan), { status: 409 })
  assert.equal(env.reads.length, 0)
  assert.equal(env.copies.length, 0)
  assert.equal((await env.api.authorize('A', input)).versionId, id)
  await Promise.all([env.api.complete('A', id, plan), env.api.complete('A', id, plan)])
  assert.deepEqual(env.copies, [{ from: 'staging/' + id, to: env.versions.get(id).objectKey }])
  assert.equal(env.reads.length, 1)
  env.bases.delete('A')
  await assert.rejects(env.api.processVersion('A', id, 0), { status: 404 })
  assert.equal(env.reads.length, 1)
})

test('另一标签页不能替换正在直传或确认的版本，同一请求可以重试，过期后才允许换内容', async () => {
  const env = fixture()
  const { plan, id, doc, input } = await upload(env, docxSample())
  const replacement = { ...input, requestId: 'other-tab', documentId: doc, digest: hash('sha256', '其他内容') }
  const reissue = await env.api.authorize('A', input)
  assert.equal(reissue.versionId, id)
  assert.ok(reissue.url)
  assert.equal(progress(env.versions.get(id)).canReplace, false)
  await assert.rejects(env.api.authorize('A', replacement), { status: 409 })

  // 将确认卡在副本读取中，签名已经过期，但确认租约仍有效。
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const read = env.files.get
  env.files.get = async (...args) => {
    started.resolve()
    await resume.promise
    return read(...args)
  }
  env.tick(299_000)
  const confirming = env.api.complete('A', id, plan)
  await started.promise
  env.tick(2000)
  await assert.rejects(env.api.authorize('A', replacement), { status: 409 })
  resume.resolve()
  assert.equal((await confirming).status, 'pending')
  assert.equal(env.versions.size, 1)

  const expired = fixture()
  const first = await upload(expired, docxSample())
  const abandoned = expired.versions.get(first.id)
  expired.tick(300_001)
  const status = progress(abandoned, +abandoned.uploadUntil + 1)
  assert.equal(status.status, 'failed')
  assert.equal(status.canReplace, true)
  const next = await expired.api.authorize('A', { ...replacement, documentId: first.doc })
  assert.notEqual(next.versionId, first.id)
  assert.equal(abandoned.deleted, true)
})

test('逐批请求推进，重复批次无副作用，重复确认和覆盖临时文件都不改写已发布原件', async () => {
  const env = fixture()
  const text = Array.from({ length: 18 }, (_, i) => '第' + (i + 1) + '段')
  const { plan, id, path, doc, input } = await upload(env, docxSample(text))
  const run = (offset) => env.api.processVersion('A', id, offset)
  assert.equal((await env.api.complete('A', id, plan)).versionId, id)
  assert.equal((await env.api.complete('A', id, plan)).versionId, id)
  assert.equal(env.copies.length, 1)
  assert.equal(env.reads.length, 1)
  env.objects.set(path, docxSample(['篡改']))
  assert.equal(env.versions.get(id).totalChunks, 18)
  assert.equal(env.calls.length, 0)
  const firstBatch = 0
  await run(firstBatch)
  await run(firstBatch)
  assert.equal(env.versions.get(id).completedChunks, 16)
  await run(16)
  assert.equal(env.docs.get(doc).activeVersionId, id)
  await run(16)
  assert.equal(env.calls.length, 2)
  assert.equal((await env.api.authorize('A', input)).url, undefined)
  assert.equal((await env.api.complete('A', id, plan)).status, 'ready')
  assert.equal((await env.preview('A', id)).text, text.join('\n'))
})

test('DOCX 允许 200 万个 Unicode 码点并保留段落位置，超过一字拒绝', async (t) => {
  const text = '𠀀' + '常用字'.repeat(99) + '甲乙'
  const paragraphs = Array(6666).fill(text)
  paragraphs.push('字'.repeat(200))
  const bytes = docxSample(paragraphs)
  const parsed = await readSample('长文.DOCX', bytes)
  const chunks = splitDocument('长文.DOCX', parsed)
  assert.ok(chunks.length > 4096)
  assert.equal(chunks.at(-1).paragraph, paragraphs.length)
  const full = sourceText(parsed)
  for (const c of chunks) assert.ok(c.text === full.slice(c.startOffset, c.endOffset))
  t.diagnostic(JSON.stringify({ bytes: bytes.length, paragraphs: parsed.length, chunks: chunks.length }))
  await assert.rejects(readSample('超长.docx', docxSample(['字'.repeat(2_000_000), '𠀀'])), { status: 413 })
})

test('DOCX 密集短段重切后仍能按片段起点定位原段落', () => {
  const paragraphs = Array.from({ length: 12_001 }, (_, index) => ({
    text: '四个字呀',
    paragraph: index + 1,
    headingPath: '章节'
  }))
  const chunks = splitDocument('短段.docx', paragraphs)
  const text = sourceText(paragraphs)
  assert.ok(chunks.length < 12000)
  for (const c of chunks) {
    assert.equal(text.slice(c.startOffset, c.endOffset), c.text)
    assert.equal(c.headingPath, '章节')
    assert.equal(c.paragraph, Math.floor((c.startOffset + 1) / 5) + 1)
  }
})

test('稠密 DOCX 本地按段、云端按页重切均可通过服务端原文定位校验', async () => {
  const name = '密集.docx'
  const bytes = docxSample(Array.from({ length: 12001 }, (_, i) => String(i).padStart(10, '0')))
  const digest = hash('sha256', bytes)
  const sections = await readSample(name, bytes)
  const { chunks } = validatePlan(name, digest, bytes, makePlan(name, sections, digest), false)
  const body = sourceText(sections)
  for (const chunk of chunks) {
    assert.equal(body.slice(chunk.startOffset, chunk.endOffset), chunk.text)
    assert.notEqual(body[chunk.startOffset], '\n')
    assert.equal(chunk.paragraph, 1 + Math.floor(chunk.startOffset / 11))
  }
  const pages = Array.from({ length: 12 }, (_, i) => ({ page: i + 1, text: '# title\n'.repeat(1001) }))
  const result = validatePlan(name, digest, bytes, makePlan(name, pages, digest), true)
  assert.deepEqual(
    [...new Set(result.chunks.map((c) => c.page))],
    pages.map((p) => p.page)
  )
})
