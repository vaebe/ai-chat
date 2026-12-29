import { test } from 'node:test'
import assert from 'node:assert/strict'
import { retryDelay } from '../lib/http.ts'

test('Retry-After 秒数和 HTTP 日期统一换算为毫秒', () => {
  const now = Date.UTC(2026, 0, 1)
  assert.equal(retryDelay(' 15 ', now), 15_000)
  assert.equal(retryDelay(new Date(now + 30_000).toUTCString(), now), 30_000)
})

test('无有效等待时间时保留批次原来的退避策略', () => {
  const now = Date.UTC(2026, 0, 1)
  for (const value of [null, undefined, '', '0', 'invalid', '9'.repeat(25), new Date(now - 1000).toUTCString()])
    assert.equal(retryDelay(value, now), undefined)
})
