import './paths.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { conversationId, conversationPage, firstTurnTitle, titleRetry } =
  await import('@/app/api/chat/conversations/rules')
const { retryBudget, retryDecision } = await import('@/lib/rate-limit')

test('会话地址保留原 ID，空白或超过 128 个字符时拒绝', () => {
  const id = 'a'.repeat(128)
  assert.equal(conversationId(id), id)
  for (const invalid of ['', '   ', id + 'x']) {
    assert.throws(() => conversationId(invalid), { status: 400 })
  }
})

test('第 11 条只用来判断还有下一页，恰好 10 条时不再翻页', () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ id: String(i), name: '记录' + i }))
  const next = { id: '10', name: '下一页首条' }
  assert.deepEqual(conversationPage([...ten, next]), { list: ten, hasMore: true })
  assert.deepEqual(conversationPage(ten), { list: ten, hasMore: false })
  assert.deepEqual(conversationPage([next]), { list: [next], hasMore: false })
})

test('标题生成最多重试两次，第一次等待 10 秒后只剩 11 秒', () => {
  const remainingMs = retryBudget(titleRetry) - 10_000
  const next = { maxRetries: titleRetry.maxRetries, attempt: 2, remainingMs, random: 0 }
  assert.equal(retryDecision(next).delayMs, 11_000)
  assert.equal(retryDecision({ ...next, hintMs: 11_001 }).stop, 'wait_budget_exceeded')
  assert.equal(retryDecision({ ...next, attempt: 3 }).stop, 'retries_exhausted')
})

const question = {
  id: 'first',
  role: 'user',
  parts: JSON.stringify([{ type: 'text', text: '  🌱一二三四五六七八九十甲乙丙丁戊己庚辛壬癸' }]),
  metadata: JSON.stringify({ turnId: 'first', turnStatus: 'completed', baseId: null })
}
const reply = {
  id: 'reply',
  role: 'assistant',
  parts: JSON.stringify([{ type: 'text', text: '首轮回答' }]),
  metadata: JSON.stringify({ turnId: 'first', turnStatus: 'completed', answerStatus: 'answered', baseId: null })
}

test('首轮选库时只截取首问前 18 个字符，没有首问则跳过', () => {
  const selected = [question, reply].map((item) => ({
    ...item,
    metadata: JSON.stringify({ ...JSON.parse(item.metadata), baseId: '手册' })
  }))
  assert.deepEqual(firstTurnTitle(selected), { name: '🌱一二三四五六七八九十甲乙丙丁戊己庚', desc: '' })
  assert.equal(firstTurnTitle([]), null)
})

test('首问仍在处理时暂缓起标题，恢复后只把最终回答交给标题模型', () => {
  const metadata = JSON.stringify({ turnId: 'first', turnStatus: 'processing', baseId: null })
  assert.equal(firstTurnTitle([{ ...question, metadata }]), null)
  const parts = JSON.stringify([
    { type: 'text', text: '正在搜索' },
    { type: 'tool-web_search', state: 'output-available', output: { count: 1 } },
    { type: 'step-start' },
    { type: 'text', text: '首轮回答' }
  ])
  const { prompt } = firstTurnTitle([question, { ...reply, parts }])
  assert.match(prompt, /首轮回答/)
  assert.doesNotMatch(prompt, /正在搜索/)
})

test('只有同一轮未选库的完整问答能交给标题模型，截断、缺字段或错轮均截取首问', () => {
  const { prompt } = firstTurnTitle([question, reply])
  assert.match(prompt, /一二三四五/)
  assert.match(prompt, /首轮回答/)

  const fallback = { name: '🌱一二三四五六七八九十甲乙丙丁戊己庚', desc: '' }
  assert.deepEqual(firstTurnTitle([question]), fallback)
  assert.deepEqual(firstTurnTitle([{ ...question, metadata: null }, reply]), fallback)
  for (const change of [
    { turnId: 'second' },
    { turnId: undefined },
    { turnStatus: undefined },
    { turnStatus: 'cancelled' },
    { answerStatus: 'partial' },
    { baseId: '另一个库' }
  ]) {
    const metadata = JSON.stringify({ ...JSON.parse(reply.metadata), ...change })
    assert.deepEqual(firstTurnTitle([question, { ...reply, metadata }]), fallback)
  }
})
