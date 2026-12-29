import './offline.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, textInput } from './import-fixtures.mjs'

const { indexBatches } = await import('@/app/ai/knowledge/import/index-batches')
const { importFile } = await import('@/app/ai/knowledge/import/import-file')
const { pageNumbers } = await import('@/components/page-numbers')
const { HttpError } = await import('@/lib/http')
const checkpoint = { id: 'v', documentId: 'd', totalChunks: 32, completedChunks: 0 }
const success = (completedChunks) =>
  Response.json({
    code: 0,
    data: { ...checkpoint, completedChunks, status: completedChunks === 32 ? 'ready' : 'indexing' }
  })
const limited = (delay) => new Response('busy', { status: 429, headers: delay ? { 'Retry-After': delay } : {} })

test('按秒数和 HTTP 日期退避，同一偏移重试，成功换批后重置次数', async (t) => {
  const now = Date.UTC(2026, 11, 29)
  t.mock.method(Date, 'now', () => now)
  const responses = [
    limited('2'),
    limited(new Date(now + 75000).toUTCString()),
    limited(),
    success(16),
    limited(),
    success(32)
  ]
  const offsets = [],
    waits = [],
    updates = []
  const result = await indexBatches(
    checkpoint,
    (p) => updates.push(p),
    false,
    async (url, init) => {
      offsets.push(JSON.parse(init.body).offset)
      return responses.shift()
    },
    async (ms) => {
      waits.push(ms)
    }
  )
  assert.equal(result.status, 'ready')
  assert.deepEqual(offsets, [0, 0, 0, 0, 16, 16])
  assert.deepEqual(waits, [2000, 75000, 30000, 5000])
  assert.deepEqual(
    updates.flatMap((p) => (p.retry ? [p.retry.attempt] : [])),
    [1, 2, 3, 1]
  )
})

test('第二批持续 429 只重试三次，关闭浏览器后可仅凭服务端断点继续，已完成分片不再提交', async () => {
  let busy = true
  const env = fixture({
    embed(_call, n) {
      if (n > 1 && busy) throw new HttpError(429, '向量服务繁忙，请稍后重试')
    }
  })
  const v = await env.stageText('A', textInput('# 测试\n正文\n'.repeat(22)))
  const posts = [],
    waits = []
  const send = async (url, init) => {
    assert.equal(url, '/api/knowledge/versions/' + v.versionId + '/process')
    const { offset, resume } = JSON.parse(init.body)
    posts.push(offset)
    try {
      return Response.json({ code: 0, data: await env.api.processVersion('A', v.versionId, offset, resume) })
    } catch (e) {
      assert.equal(e.status, 429)
      return limited()
    }
  }
  await assert.rejects(
    indexBatches(
      { id: v.versionId, documentId: v.documentId, totalChunks: v.totalChunks, completedChunks: 0 },
      () => {},
      false,
      send,
      async (ms) => {
        waits.push(ms)
        assert.equal(env.versions.get(v.versionId).leaseId, null)
      }
    ),
    /重试 3 次/
  )
  assert.deepEqual(waits, [5000, 15000, 30000])
  assert.deepEqual(posts, [0, 16, 16, 16, 16])
  const saved = await env.api.status('A', v.versionId)
  assert.equal(saved.completedChunks, 16)
  assert.equal(saved.resume.name, '手册.md')
  assert.equal(env.docs.get(v.documentId).activeVersionId, null)
  await assert.rejects(env.api.processVersion('B', v.versionId, 16, true), { status: 404 })
  busy = false
  const result = await importFile({ resume: { ...saved, documentId: v.documentId } }, () => {}, send)
  assert.equal(posts.at(-1), 16)
  assert.equal(result.status, 'ready')
  assert.equal(env.copies.length, 1)
  assert.equal(env.versions.size, 1)
  assert.equal(env.chunks.get(v.versionId).filter((c) => c.embedding).length, 22)
  assert.equal((await env.api.status('A', v.versionId)).resume, undefined)
})

test('主动继续可以恢复旧版已经标为失败的索引，不能跳过未写入的批次或覆盖不同文件', async () => {
  const env = fixture()
  const v = await env.stageText('A', textInput('# 分段\n正文\n'.repeat(19)))
  await env.api.processVersion('A', v.versionId, 0)
  const saved = env.versions.get(v.versionId)
  saved.status = 'failed'
  saved.errorCode = '向量服务繁忙，请稍后重试'
  assert.ok((await env.api.status('A', v.versionId)).resume)
  await assert.rejects(env.api.processVersion('A', v.versionId, 17, true), { status: 409 })
  assert.equal((await env.api.processVersion('A', v.versionId, 16)).status, 'failed')
  assert.equal(env.calls.length, 1)
  assert.equal((await env.api.processVersion('A', v.versionId, 16, true)).status, 'ready')
  assert.equal(env.calls[1].texts.length, 3)
  const next = await env.stageText('A', textInput('换了内容', { documentId: v.documentId }))
  assert.notEqual(next.versionId, v.versionId)
  assert.equal(next.completedChunks, 0)
})

test('非限流错误和未知响应绝不自动重试', async () => {
  for (const fn of [
    () => Response.json({ code: 503, msg: '暂时不可用' }, { status: 503 }),
    () => new Response('错误'),
    () => {
      throw new Error('断网')
    }
  ]) {
    let requests = 0
    await assert.rejects(
      indexBatches(
        checkpoint,
        () => {},
        false,
        async () => {
          requests++
          return fn()
        },
        assert.fail
      )
    )
    assert.equal(requests, 1)
  }
})

test('预览页码保留首尾和相邻页，小页数完整显示，大文档控制在七格', () => {
  assert.deepEqual(pageNumbers(3, 3), [1, 2, 3])
  assert.deepEqual(pageNumbers(1, 12), [1, 2, 3, 4, 5, null, 12])
  assert.deepEqual(pageNumbers(60, 210), [1, null, 59, 60, 61, null, 210])
  assert.deepEqual(pageNumbers(2000, 2000), [1, null, 1996, 1997, 1998, 1999, 2000])
})
