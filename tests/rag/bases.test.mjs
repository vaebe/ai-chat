import './offline.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { listChunks, removeResource } = await import('@/app/ai/knowledge/server/bases')

const expected = {
  id: 'handbook',
  name: '员工手册',
  documentCount: 0,
  conversationCount: 1,
  updatedAt: '2026-01-01T00:00:00.000Z'
}

function fixture(current) {
  const steps = []
  const run = (execute) =>
    execute(async (sql, args) => {
      if (sql.includes('pg_advisory_xact_lock')) {
        assert.deepEqual(args, ['documents:owner'])
        steps.push('account')
      } else if (sql.startsWith('SELECT id FROM knowledge_base')) {
        assert.match(sql, /FOR UPDATE/)
        assert.deepEqual(args, ['owner', expected.id])
        steps.push('base')
        return current ? [{ id: current.id }] : []
      } else if (sql.includes('GROUP BY b.id')) {
        assert.deepEqual(args, ['owner', expected.id])
        steps.push('snapshot')
        return [{ ...current, updatedAt: new Date(current.updatedAt) }]
      } else {
        steps.push(sql.split(' ').slice(0, 2).join(' '))
      }
      return []
    })
  return { steps, run }
}

test('确认后新增文档、改名、替换或关联会话变化时，先锁库再复核，拒绝执行任何删除', async () => {
  for (const change of [
    { documentCount: 1 },
    { name: '新员工手册' },
    { updatedAt: '2026-01-01T00:00:00.001Z' },
    { conversationCount: 2 }
  ]) {
    const { run, steps } = fixture({ ...expected, ...change })
    await assert.rejects(removeResource('owner', { kind: 'base', expected }, run), { status: 409 })
    assert.deepEqual(steps, ['account', 'base', 'snapshot'])
  }
})

test('不能只凭库 ID 删除，库已删除或不属于当前用户时也不写入', async () => {
  const { run, steps } = fixture(null)
  await assert.rejects(removeResource('owner', { kind: 'base', expected: { id: expected.id } }, run), {
    name: 'ZodError'
  })
  assert.deepEqual(steps, [])
  await assert.rejects(removeResource('owner', { kind: 'base', expected }, run), { status: 404 })
  assert.deepEqual(steps, ['account', 'base'])
})

test('刷新后确认最新范围，复核通过后才删除库和文档并通知关联会话重选', async () => {
  const refreshed = { ...expected, documentCount: 1 }
  const { run, steps } = fixture(refreshed)
  assert.equal(await removeResource('owner', { kind: 'base', expected: refreshed }, run), true)
  assert.deepEqual(steps.slice(0, 4), ['account', 'base', 'snapshot', 'UPDATE knowledge_base'])
  assert.ok(steps.includes('UPDATE conversation_scope'))
  assert.ok(steps.includes('UPDATE knowledge_document'))
  assert.ok(steps.includes('UPDATE document_version'))
})

test('删除文档持锁比对名称、正式版和待发布版，过期确认不会触发写入', async () => {
  const snapshot = { id: 'doc', name: 'A.md', activeVersionId: 'a', pendingVersionId: null }
  const target = { kind: 'document', expected: snapshot }
  for (const change of [{ name: 'B.md' }, { activeVersionId: 'b' }, { pendingVersionId: 'b' }, {}]) {
    const writes = []
    const run = (fn) =>
      fn(async (sql, args) => {
        if (sql.includes('pg_advisory_xact_lock')) return []
        if (sql.includes('FOR UPDATE OF b,d')) {
          assert.deepEqual(args, ['owner', 'doc'])
          assert.match(sql, /d\."activeVersionId",d\."pendingVersionId"/)
          return [{ ...snapshot, ...change, baseId: 'base' }]
        }
        writes.push(sql)
        return []
      })
    if (Object.keys(change).length) {
      await assert.rejects(removeResource('owner', target, run), { status: 409 })
      assert.equal(writes.length, 0)
    } else {
      await removeResource('owner', target, run)
      assert.ok(writes.some((sql) => sql.includes('UPDATE document_version')))
    }
  }
  await assert.rejects(removeResource('owner', { kind: 'document', id: 'doc' }, assert.fail), { name: 'ZodError' })
})

const chunk = {
  id: 'c20',
  ordinal: 20,
  name: '手册.txt',
  totalChunks: 41,
  text: '📖下一段',
  headingPath: '',
  page: null,
  paragraph: null,
  startOffset: 100,
  endOffset: 105,
  previousEnd: 102
}

test('翻页读取前一片的结束位置，重叠按原文偏移切分，保留完整的 Unicode 字符', async () => {
  const result = await listChunks('A', 'base', 'version', 2, async (_, args) => {
    assert.deepEqual(args, ['A', 'base', 'version', null, 20, 20])
    return [chunk, { ...chunk, id: 'c21', ordinal: 21, startOffset: 110, endOffset: 115, previousEnd: 105 }]
  })
  assert.equal(result.page, 2)
  assert.equal(result.pages, 3)
  assert.equal(result.totalChunks, 41)
  const [first, second] = result.items
  assert.equal(first.text.slice(0, first.overlap), '📖')
  assert.equal(second.overlap, 0)
})

test('按命中 ID 定位到它所在的列表页，只返回阅读所需字段', async () => {
  const result = await listChunks('A', 'base', 'version', 'c20', async (_, args) => {
    assert.deepEqual(args, ['A', 'base', 'version', 'c20', 0, 20])
    return [{ ...chunk, page: 14, headingPath: '附录', previousEnd: null, embedding: [1, 2], objectKey: 'private' }]
  })
  assert.equal(result.page, 2)
  assert.deepEqual(result.items, [
    {
      id: 'c20',
      ordinal: 20,
      text: chunk.text,
      headingPath: '附录',
      page: 14,
      paragraph: undefined,
      startOffset: 100,
      overlap: 0
    }
  ])
})

test('拒绝无效位置、无效库或版本，已不可见的分片不会回退到首页', async () => {
  const unexpected = async () => assert.fail('无效输入不应执行 SQL')
  for (const target of [0, -1, 1.5, 601, '', 'bad id', null, {}]) {
    await assert.rejects(listChunks('A', 'base', 'version', target, unexpected), { name: 'ZodError' })
  }
  await assert.rejects(listChunks('A', '', 'version', 1, unexpected), { name: 'ZodError' })
  await assert.rejects(listChunks('A', 'base', 'bad/id', 1, unexpected), { name: 'ZodError' })
  await assert.rejects(
    listChunks('A', 'base', 'version', 'removed', async () => []),
    { status: 404 }
  )
})
