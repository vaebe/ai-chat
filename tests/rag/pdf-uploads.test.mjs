import './offline.mjs'
import assert from 'node:assert/strict'
import { hash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { fixture } from './import-fixtures.mjs'
import { pdfSample, readSample } from './file-samples.mjs'

const { llamaParse } = await import('@/app/ai/knowledge/import/server/cloud')
const { makePlan } = await import('@/app/ai/knowledge/import/split')

const original = pdfSample(Array.from({ length: 13 }, (_, i) => 'Page' + (i + 1)))
function application(range, documentId) {
  return {
    name: '报表.pdf',
    requestId: randomUUID(),
    baseId: 'manuals',
    size: original.length,
    digest: hash('sha256', original),
    preparation: 'worker-cloud',
    documentId,
    ...range
  }
}

test('同一份 PDF 再次选择相同页码时复用正在识别的任务，其他账号不能接管', async () => {
  const requests = []
  const cloud = llamaParse('offline', async (url, init) => {
    requests.push(init.method)
    if (init.method === 'POST' && url.endsWith('/parse/upload')) return Response.json({ id: 'job' })
    assert.equal(url, 'https://api.cloud.llamaindex.ai/api/v2/parse/job?expand=markdown,usage')
    return Response.json({ job: { id: 'job', status: 'RUNNING' } })
  })
  const { api, objects } = fixture({ cloud })
  const selection = { pdfSelection: { pageCount: 13, pages: [12] } }
  const first = await api.authorize('A', application(selection))
  objects.set(new URL(first.url).pathname.slice(1), original)
  await api.recognize('A', first.versionId)
  const again = application(selection, first.documentId)
  await assert.rejects(api.authorize('B', { ...again, baseId: 'private' }), { status: 404 })
  await assert.rejects(api.recognize('B', first.versionId), { status: 404 })
  const reused = await api.authorize('A', again)
  assert.equal(reused.versionId, first.versionId)
  assert.equal(reused.unchanged, true)
  await api.recognize('A', reused.versionId)
  assert.deepEqual(requests, ['POST', 'GET'])
})

test('同一 PDF 切换指定页、整份与本地时只复用相同范围，替换发布前旧版仍可预览', async () => {
  const sent = []
  const cloud = llamaParse('offline', async (url, init) => {
    if (init.method === 'POST' && url.endsWith('/parse/upload')) {
      const pdf = await readSample('识别.pdf', await init.body.get('file').arrayBuffer())
      sent.push(pdf.map(({ text }) => text))
      return Response.json({ id: 'job' })
    }
    assert.equal(init.method, 'GET')
    assert.equal(url, 'https://api.cloud.llamaindex.ai/api/v2/parse/job?expand=markdown,usage')
    const pages = sent.at(-1).map((text, i) => ({ page_number: i + 1, success: true, markdown: '识别' + text }))
    return Response.json({ job: { id: 'job', status: 'COMPLETED' }, markdown: { pages } })
  })
  const { api, objects, preview } = fixture({ cloud })
  const local = await readSample('报表.pdf', original)
  const whole = {}
  const only12 = { pdfSelection: { pageCount: 13, pages: [12] } }
  const only13 = { pdfSelection: { pageCount: 13, pages: [13] } }
  const localOnly = { preparation: 'worker' }
  const ranges = [only12, whole, only12, only13, localOnly, whole]
  let documentId
  let previous
  for (const [index, range] of ranges.entries()) {
    const input = application(range, documentId)
    const { versionId, documentId: doc, url } = await api.authorize('A', input)
    documentId = doc
    assert.notEqual(versionId, previous)
    if (previous) assert.equal((await preview('A', previous, 12)).pages, 13)
    const changed = application(ranges[index + 1] ?? only12, documentId)
    await assert.rejects(api.authorize('A', changed), { status: 409 })
    objects.set(new URL(url).pathname.slice(1), original)
    const pages = structuredClone(local)
    if (input.preparation === 'worker-cloud') {
      await api.recognize('A', versionId)
      const result = await api.recognize('A', versionId)
      for (const { page, text } of result.pages) pages[(range.pdfSelection?.pages[page - 1] ?? page) - 1].text = text
    }
    await api.complete('A', versionId, makePlan(input.name, pages, input.digest))
    assert.equal((await api.processVersion('A', versionId, 0)).status, 'ready')
    const repeat = { ...input, documentId, requestId: randomUUID() }
    const reused = await api.authorize('A', repeat)
    assert.equal(reused.versionId, versionId)
    assert.equal(reused.status, 'ready')
    assert.equal(reused.url, undefined)
    await assert.rejects(api.authorize('A', { ...changed, requestId: repeat.requestId }), { status: 409 })
    if (range === only12) {
      const differentCount = { ...repeat, pdfSelection: { pageCount: 14, pages: [12] } }
      await assert.rejects(api.authorize('A', differentCount), { status: 409 })
    }
    assert.equal(
      (await preview('A', versionId, 13)).text,
      range === whole || range === only13 ? '识别Page13' : 'Page13'
    )
    previous = versionId
  }
  const allPages = local.map(({ text }) => text)
  assert.deepEqual(sent, [['Page12'], allPages, ['Page12'], ['Page13'], allPages])
})
