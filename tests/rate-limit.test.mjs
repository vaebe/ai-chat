import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HttpError } from '../lib/http.ts'
import { ApiError } from '../lib/request.ts'
import {
  createTurnRetryBudget,
  errorStatusCode,
  isRateLimited,
  RateLimitError,
  retryAfterMs,
  retryBudget,
  retryDecision
} from '../lib/rate-limit.ts'

test('同轮换关键词从首次退避开始，共享已安排的次数和等待时间，不影响其他入口和下一轮', () => {
  const lookup = createTurnRetryBudget(5, 90_000)
  const independent = createTurnRetryBudget(2, 21_000)
  const first = { ...lookup }
  first.onRetry({ attempt: 1, delayMs: 6000 })
  first.onRetry({ attempt: 2, delayMs: 78000 })
  const second = { ...lookup }
  assert.equal(second.maxRetries, 3)
  assert.equal(second.maxTotalWaitMs, 6000)
  const decision = retryDecision({
    attempt: 1,
    random: 0,
    maxRetries: second.maxRetries,
    remainingMs: second.maxTotalWaitMs
  })
  assert.equal(decision.delayMs, 6000)
  second.onRetry({ attempt: 1, delayMs: decision.delayMs })
  assert.equal(lookup.maxTotalWaitMs, 0)
  assert.equal(lookup.maxRetries, 2)
  assert.equal(independent.maxRetries, 2)
  assert.equal(independent.maxTotalWaitMs, 21000)
  const next = createTurnRetryBudget(5, 90_000)
  assert.equal(next.maxRetries, 5)
  assert.equal(next.maxTotalWaitMs, 90000)
})

test('只接受服务端、SDK 或客户端明确的数值 429', () => {
  for (const error of [
    new RateLimitError(''),
    new HttpError(429, ''),
    { statusCode: 429 },
    new ApiError('', 429, 200),
    new ApiError('', -1, 429)
  ])
    assert.equal(isRateLimited(error), true)
  for (const error of [
    null,
    new Error('429'),
    { code: 429 },
    { status: 429 },
    { statusCode: '429' },
    new HttpError(503, '429'),
    new ApiError('429', -1, 0)
  ])
    assert.equal(isRateLimited(error), false)
})

test('限流诊断只保留当前错误明确提供的数值状态码', () => {
  assert.equal(errorStatusCode(new ApiError('', 429, 200)), 429)
  assert.equal(errorStatusCode(new HttpError(409, '')), 409)
  assert.equal(errorStatusCode({ statusCode: 429 }), 429)
  assert.equal(errorStatusCode({ statusCode: 503 }), 503)
  assert.equal(errorStatusCode(new Error('429')), undefined)
  assert.equal(errorStatusCode({ statusCode: '429' }), undefined)
  assert.equal(errorStatusCode(new ApiError('', -1, 0)), undefined)
})

test('多个等待提示取最大值，支持毫秒、秒、HTTP 日期和不同大小写', () => {
  const now = Date.UTC(2026, 0, 1)
  assert.equal(retryAfterMs(new RateLimitError('', 7001), now), 7001)
  const headers = new Headers({ 'retry-after-Ms': '8001', 'Retry-After': '8' })
  assert.equal(retryAfterMs(new ApiError('', 429, 429, undefined, headers), now), 8001)
  const responseHeaders = { 'Retry-After': new Date(now + 9000).toUTCString() }
  assert.equal(retryAfterMs({ responseHeaders, cause: { responseHeaders: { 'RETRY-AFTER-MS': '8500' } } }, now), 9000)
  assert.equal(retryAfterMs({ responseHeaders, cause: { responseHeaders: { 'retry-After': '12' } } }, now), 12000)
  for (const value of ['0', '-45', '2.5', '99e2', 'invalid', new Date(now - 1).toUTCString()]) {
    assert.equal(retryAfterMs({ responseHeaders: { 'retry-after': value, 'retry-after-ms': value } }, now), undefined)
  }
})

test('默认预算取每次最长等待之和，次数和预算均为非负安全整数', () => {
  assert.equal(retryBudget({ maxRetries: 0 }), 0)
  assert.equal(retryBudget({ maxRetries: 2 }), 21000)
  assert.equal(retryBudget({ maxRetries: 5 }), 90000)
  assert.equal(retryBudget({ maxRetries: 5, maxTotalWaitMs: 0 }), 0)
  for (const invalid of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null, '5']) {
    assert.throws(() => retryBudget({ maxRetries: invalid }), RangeError)
    assert.throws(() => retryBudget({ maxRetries: 1, maxTotalWaitMs: invalid }), RangeError)
  }
})

test('每次独立取整毫秒抖动，首次 6.5 秒后第二次可等待 13 秒', () => {
  const delays = (random) =>
    [1, 2, 3, 4, 5].map((attempt) => retryDecision({ attempt, random, maxRetries: 5, remainingMs: 90000 }).delayMs)
  assert.deepEqual(delays(0), [6000, 11000, 16000, 21000, 26000])
  assert.deepEqual(delays(1 - Number.EPSILON), [8000, 13000, 18000, 23000, 28000])
  assert.equal(delays(0.25)[0], 6500)
  const sum = (values) => values.reduce((a, b) => a + b)
  assert.equal(sum(delays(0).slice(0, 2)), 17000)
  assert.equal(sum(delays(1 - Number.EPSILON).slice(0, 2)), 21000)
  assert.equal(sum(delays(0)), 80000)
  assert.equal(sum(delays(1 - Number.EPSILON)), 90000)
})

test('只允许配置的额外次数，提示不能缩短退避或超过剩余预算', () => {
  const first = { attempt: 1, maxRetries: 5, remainingMs: 90000, random: 0 }
  for (const maxRetries of [0, 2, 5]) {
    if (maxRetries) assert.ok(retryDecision({ ...first, attempt: maxRetries, maxRetries }).delayMs)
    assert.equal(retryDecision({ ...first, attempt: maxRetries + 1, maxRetries }).stop, 'retries_exhausted')
  }
  assert.equal(retryDecision({ ...first, hintMs: 1000 }).delayMs, 6000)
  assert.equal(retryDecision({ ...first, hintMs: 90000 }).delayMs, 90000)
  assert.equal(retryDecision({ ...first, hintMs: 90001 }).stop, 'wait_budget_exceeded')
  assert.equal(retryDecision({ ...first, remainingMs: 5999 }).stop, 'wait_budget_exceeded')
})
