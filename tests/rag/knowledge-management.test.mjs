import './paths.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { baseInput, baseConfirmation, documentConfirmation } = await import('@/app/api/knowledge/bases')
const { excerptUnavailable } = await import('@/app/ai/knowledge/excerpts')
const { isDeleteConflict } = await import('@/app/ai/knowledge/api')
const { ApiError } = await import('@/lib/request')

test('新建和编辑只能提交库名和说明，不能用正文改写资源 ID', () => {
  assert.deepEqual(baseInput.parse({ name: '  手册  ' }), { name: '手册', description: '' })
  assert.deepEqual(baseInput.parse({ name: '手册', description: '  研发  ' }), { name: '手册', description: '研发' })
  for (const input of [
    { name: ' ' },
    { name: '库'.repeat(81) },
    { name: '手册', description: '文'.repeat(501) },
    { name: '手册', id: 'B' }
  ]) {
    assert.equal(baseInput.safeParse(input).success, false)
  }
})

test('删除确认必须带上用户所见的库统计或文档双版本，目标 ID 只来自地址', () => {
  const base = { name: '手册', updatedAt: '2026-01-01T00:00:00.000Z', documentCount: 2, conversationCount: 0 }
  assert.deepEqual(baseConfirmation.parse(base), base)
  for (const field of Object.keys(base))
    assert.equal(baseConfirmation.safeParse({ ...base, [field]: undefined }).success, false)
  assert.equal(baseConfirmation.safeParse({ ...base, id: 'B' }).success, false)
  assert.equal(baseConfirmation.safeParse({ ...base, conversationCount: -1 }).success, false)
  const document = { name: '手册.pdf', activeVersionId: null, pendingVersionId: 'draft-2' }
  assert.deepEqual(documentConfirmation.parse(document), document)
  for (const field of Object.keys(document))
    assert.equal(documentConfirmation.safeParse({ ...document, [field]: undefined }).success, false)
  assert.equal(documentConfirmation.safeParse({ ...document, id: 'another' }).success, false)
})

test('只有原文请求的 HTTP 404 和 410 显示来源不可用，网络和服务错误允许重试', () => {
  for (const status of [404, 410]) assert.equal(excerptUnavailable(new ApiError('不可读', 123, status)), true)
  for (const status of [0, 401, 429, 503])
    assert.equal(excerptUnavailable(new ApiError('来源不可用', 404, status)), false)
  assert.equal(excerptUnavailable(new Error('来源不可用')), false)
  assert.equal(excerptUnavailable(undefined), false)
})

test('删除目标已不存在或确认内容过期时刷新，其他错误保留确认窗口', () => {
  for (const status of [404, 409]) assert.equal(isDeleteConflict(new ApiError('已变化', 123, status)), true)
  for (const status of [0, 403, 410, 503]) assert.equal(isDeleteConflict(new ApiError('失败', 409, status)), false)
})
