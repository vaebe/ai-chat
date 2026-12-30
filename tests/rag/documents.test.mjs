import './paths.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { textBytes } = await import('@/app/ai/knowledge/import/limits')
const { decodeText, splitDocument, makePlan } = await import('@/app/ai/knowledge/import/split')

test('中文、混合换行、表格、代码、表情与长段的原文位置可以还原', () => {
  const text = [
    '# 研发手册\r\n## 联网工具\n每次可以读取 1～20 个公开网页，每页最多 8,000 字。',
    '\r\n\r\n上一篇：主页\n',
    '| 操作 | 限额 |\r\n| --- | --- |\n| 搜索 | 6 |\r',
    '```ts\nconst greeting="你好🌳"\n```\n',
    '🍎语句。'.repeat(360),
    '\n下一篇：新功能\n© 2026'
  ].join('')
  const chunks = splitDocument('研发.md', text)
  assert.ok(chunks.some((c) => c.prefix.includes('研发手册 › 联网工具')))
  assert.ok(chunks.some((c) => c.prefix.includes('| 操作') && c.text.includes('搜索')))
  assert.ok(chunks.some((c) => c.text.startsWith('```ts') && c.text.endsWith('```')))
  for (const c of chunks) {
    assert.ok(c.text.isWellFormed())
    assert.equal(text.slice(c.startOffset, c.endOffset), c.text)
    assert.ok(Buffer.byteLength(c.prefix + c.text) <= 2048)
    assert.doesNotMatch(c.text, /上一篇|下一篇|©/)
  }
  const long = splitDocument('极长'.repeat(75), '🍎'.repeat(1200))
  for (let i = 1; i < long.length; i++) {
    assert.equal((long[i - 1].endOffset - long[i].startOffset) / 2, 80)
    assert.ok(Buffer.byteLength(long[i].prefix + long[i].text) <= 2048)
  }
})

test('文本按 Unicode 码点计数，并校验空白、文件大小和编码', () => {
  assert.equal(decodeText(Buffer.from('\uFEFF' + '📖'.repeat(2_000_000))).length, 4_000_000)
  assert.throws(() => decodeText(Buffer.from('📖'.repeat(2_000_000) + 'a')), { status: 413 })
  assert.throws(() => makePlan('文件.txt', '   ', 'digest'), /正文/)
  assert.throws(() => decodeText(Buffer.from([255])), { status: 400 })
  assert.throws(() => decodeText(Buffer.from('x\0y')), { status: 400 })
  assert.throws(() => decodeText(Buffer.alloc(textBytes + 1)), { status: 413 })
})

test('密集短标题不会使未超字数上限的 Markdown 因分段过多被拒绝', () => {
  const text = '# 小节\n文字\n'.repeat(12_001)
  const chunks = splitDocument('密集标题.md', text)
  assert.ok(chunks.length < 12000)
  assert.equal(chunks[0].startOffset, 0)
  assert.equal(chunks.at(-1).endOffset, text.length)
  for (const chunk of chunks) assert.equal(text.slice(chunk.startOffset, chunk.endOffset), chunk.text)
})

test('正常版权条款可检索，独立版权年份仍按页脚处理', () => {
  for (const text of [
    '版权所有人可以在 7 天内申请撤回授权。',
    'Copyright law permits schools to copy up to 10 pages.'
  ]) {
    assert.equal(splitDocument('条款.txt', text)[0].text, text)
    const chunks = splitDocument('条款.txt', '引言\n' + text + '\n结论\n© 2026')
    assert.ok(chunks.some((c) => c.text.includes(text)))
    assert.ok(!chunks.some((c) => c.text.includes('©')))
  }
})

const { indexProfile } = await import('@/app/api/knowledge/search/profile')
const { indexBatchSize, advanceIndexBatch, interruptIndexBatch } = await import('@/app/api/knowledge/versions')

test('续跑按已提交的段数领取一批，迟到的请求只读进度，不能跳过未处理的段', () => {
  const v = { status: 'indexing', uploaded: true, indexProfile, completedChunks: 16, totalChunks: 35 }
  assert.equal(indexBatchSize(v, 0, true), 0)
  assert.equal(indexBatchSize(v, 16, true), 16)
  assert.throws(() => indexBatchSize(v, 32, true), { status: 409 })
})

test('失败后由用户主动续跑末批，缺少已确认分段或索引配置变更时拒绝续跑', () => {
  const v = { status: 'failed', uploaded: true, indexProfile, completedChunks: 32, totalChunks: 35 }
  assert.equal(indexBatchSize(v, 32, false), 0)
  assert.equal(indexBatchSize(v, 32, true), 3)
  assert.throws(() => indexBatchSize({ ...v, uploaded: false }, 32, true), { status: 409 })
  assert.throws(() => indexBatchSize({ ...v, indexProfile: 'old' }, 32, true), { status: 409 })
})

test('只提交完整的一批，末批完成才就绪，处理权随每次提交一起释放', () => {
  const batch = {
    status: 'indexing',
    uploaded: true,
    indexProfile,
    completedChunks: 16,
    totalChunks: 35,
    leaseId: 'second',
    leaseUntil: new Date(1000)
  }
  const partial = advanceIndexBatch(batch, batch, 16, 500)
  assert.equal(partial.status, 'indexing')
  assert.equal(partial.completedChunks, 32)
  assert.equal(partial.leaseId, null)
  assert.equal(partial.leaseUntil, null)
  const last = { ...batch, completedChunks: 32, leaseId: 'last' }
  assert.throws(() => advanceIndexBatch(last, last, 2, 500), { status: 409 })
  const ready = advanceIndexBatch(last, last, 3, 500)
  assert.equal(ready.status, 'ready')
  assert.equal(ready.completedChunks, 35)
  assert.equal(ready.leaseId, null)
  assert.equal(ready.leaseUntil, null)
  assert.equal(indexBatchSize(ready, 35, true), 0)
})

test('过期或已转交的批次不能提交向量，段数变化时也不能发布', () => {
  const batch = {
    status: 'indexing',
    uploaded: true,
    indexProfile,
    completedChunks: 16,
    totalChunks: 32,
    leaseId: 'original',
    leaseUntil: new Date(1000)
  }
  assert.throws(() => advanceIndexBatch(batch, batch, 16, 1000), { status: 409 })
  assert.throws(() => advanceIndexBatch({ ...batch, leaseId: 'new' }, batch, 16, 500), { status: 409 })
  assert.throws(() => advanceIndexBatch({ ...batch, totalChunks: 33 }, batch, 16, 500), { status: 409 })
})

test('超时释放原处理权并保留续跑位置，限流可重试，迟到的失败不能覆盖新批次', () => {
  const batch = {
    status: 'indexing',
    uploaded: true,
    indexProfile,
    completedChunks: 16,
    totalChunks: 32,
    leaseId: 'original',
    leaseUntil: new Date(1000)
  }
  const failed = interruptIndexBatch(batch, batch, 'failed', '向量服务超时')
  assert.equal(failed.leaseId, null)
  assert.equal(failed.leaseUntil, null)
  assert.equal(failed.errorCode, '向量服务超时')
  assert.equal(failed.completedChunks, 16)
  assert.equal(indexBatchSize(failed, 16, true), 16)
  const limited = interruptIndexBatch(batch, batch, 'pending', '限流')
  assert.equal(indexBatchSize(limited, 16, false), 16)
  assert.equal(interruptIndexBatch({ ...batch, leaseId: 'new' }, batch, 'failed', '超时'), null)
})
