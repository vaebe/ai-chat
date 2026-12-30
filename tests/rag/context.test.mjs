import './paths.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { convertToModelMessages } from 'ai'

const { estimateMessageTokens, fitToolStep, historyWithin, inputBudget } = await import('@/app/api/chat/context')

test('目录缺少数据时保留默认模型的附件预算，已知窗口优先', () => {
  const model = 'deepseek/deepseek-v4.1-flash-1214'
  const files = Array.from({ length: 20 }, () => ({
    type: 'file',
    mediaType: 'image/png',
    url: 'data:image/png;base64,AA=='
  }))
  const cost = estimateMessageTokens(files)
  assert.equal(inputBudget(model), 12288)
  assert.ok(inputBudget(model, files) >= cost + 1000)
  assert.ok(inputBudget('unknown-model', files) < cost)
  assert.equal(inputBudget(model, files, 8192), 4096)
  assert.equal(inputBudget('new-model', [], 1048576), 1044480)
})

test('普通聊天图片按媒体预留预算，首轮和追问都不按 Base64 长度裁剪，剩余空间不足时保留历史文字', async () => {
  const file = {
    type: 'file',
    mediaType: 'image/png',
    url: 'data:image/png;base64,' + Buffer.alloc(30 * 1024).toString('base64')
  }
  const user = { id: 'u1', role: 'user', parts: [file, { type: 'text', text: '解释截图' }] }
  const reply = { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: '这是报错信息' }] }
  const next = { id: 'u2', role: 'user', parts: [{ type: 'text', text: '怎么排查？' }] }
  const budget = 8000
  assert.equal(estimateMessageTokens([file]), estimateMessageTokens([{ ...file, url: 'data:image/png;base64,AA==' }]))
  assert.ok(estimateMessageTokens(user.parts) < budget)
  const kept = historyWithin([{ user, assistant: reply }], budget - estimateMessageTokens(next.parts))
  assert.deepEqual(kept, [user, reply])
  const input = await convertToModelMessages([...kept, next])
  assert.deepEqual(fitToolStep(input, budget), input)
  const withoutFile = historyWithin([{ user, assistant: reply }], 500)
  assert.equal(withoutFile[0].parts[0].text, '解释截图')
  assert.match(withoutFile[0].parts[1].text, /已省略/)
  assert.equal(user.parts[0], file)
  assert.throws(() => fitToolStep(input.slice(0, 1), 500), /减少附件/)
})

test('历史挤占空间时先移除旧问答，保留本轮超过 4000 字的完整检索结果', () => {
  const call = { toolCallId: 'q', toolName: 'search_knowledge' }
  const value = JSON.stringify({ status: 'ready', passages: [{ ref: 'K1', text: '规'.repeat(4600) }] })
  const current = [
    { role: 'user', content: '查看规定' },
    { role: 'assistant', content: [{ ...call, type: 'tool-call', input: { query: '规定' } }] },
    { role: 'tool', content: [{ ...call, type: 'tool-result', output: { type: 'text', value } }] }
  ]
  const previous = [
    { role: 'user', content: '历史问题' },
    { role: 'assistant', content: '历史回答'.repeat(250) }
  ]
  const kept = fitToolStep([...previous, ...current], 5000)
  assert.equal(kept.length, 3)
  assert.equal(kept.at(-1).content[0].output.value.length, value.length)
  assert.deepEqual(kept, current)
})

test('多个同轮工具结果共用预算，保留每个调用和对应的结果，空间不足时拒绝超预算请求', () => {
  const messages = [{ role: 'user', content: '对比四份网页资料' }]
  for (let i = 0; i < 4; i++) {
    const id = { toolName: 'web_fetch', toolCallId: 't' + i }
    messages.push(
      { role: 'assistant', content: [{ ...id, type: 'tool-call', input: {} }] },
      { role: 'tool', content: [{ ...id, type: 'tool-result', output: { type: 'text', value: '资料'.repeat(4000) } }] }
    )
  }
  const kept = fitToolStep(messages, 12288)
  assert.ok(estimateMessageTokens(kept) <= 12288)
  assert.equal(kept.length, messages.length)
  assert.equal(kept[0], messages[0])
  for (let i = 2; i < kept.length; i += 2) {
    assert.equal(kept[i - 1].content[0].toolCallId, kept[i].content[0].toolCallId)
    assert.match(kept[i].content[0].output.value, /^资料.+截短/)
  }
  assert.equal(messages[2].content[0].output.value.length, 8000)
  assert.throws(() => fitToolStep(messages, 50), /缩小提问范围/)
})
