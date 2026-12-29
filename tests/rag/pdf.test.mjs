import './paths.mjs'
import { hash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pdfSample } from './file-samples.mjs'

const { pdfPages } = await import('@/app/ai/knowledge/import/pdf')
const { makePlan } = await import('@/app/ai/knowledge/import/split')
const { validatePlan } = await import('@/app/ai/knowledge/import/server/validate-plan')
const { validateUpload } = await import('@/app/ai/knowledge/import/formats')
const { pdfBytes, fileBytes } = await import('@/app/ai/knowledge/import/limits')

const pages = [
  { page: 1, text: '中文手册' },
  { page: 2, text: '' }
]

test('插件输出拒绝缺页、乱序、伪造位置、无效字符和超限内容', () => {
  for (const bad of [[], [pages[1]], [pages[0], pages[0]], [{ page: 1, text: 'a\0b' }], [{ page: 1, text: 42 }]])
    assert.throws(() => pdfPages(bad), { status: 400 })
  assert.throws(() => pdfPages(pages, 3), /缺页/)
  assert.throws(() => pdfPages([{ page: 1, text: '字'.repeat(2000001) }]), { status: 413 })
  assert.throws(() => pdfPages(Array(2001).fill(pages[0])), { status: 413 })
  assert.deepEqual(pdfPages([{ ...pages[0], headingPath: '非法标题' }]), [pages[0]])
})

test('PDF 合并统计多页文字，扩展汉字按一个字计入 200 万上限', () => {
  const pages = [
    { page: 1, text: '字'.repeat(1_999_999) },
    { page: 2, text: '𠀀' }
  ]
  assert.equal(pdfPages(pages).length, 2)
  pages[1].text += '字'
  assert.throws(() => pdfPages(pages), { status: 413 })
})

test('PDF 独立大小边界，DOCX 上限保持不变，长文本分批处理', () => {
  assert.equal(validateUpload('book.PDF', pdfBytes).maxBytes, pdfBytes)
  assert.throws(() => validateUpload('book.pdf', pdfBytes + 1), { status: 413 })
  assert.throws(() => validateUpload('file.docx', fileBytes + 1), { status: 413 })
  assert.ok(validateUpload('file.txt', 128 * 1024 + 1).maxBytes > 128 * 1024)
})

test('解析结果不可越过页边界，不接受错版本、越界切点、伪造页码或超出单段字节预算', () => {
  const bytes = pdfSample(['一', '二'])
  const digest = hash('sha256', bytes)
  const pages = [
    { page: 1, text: '一' },
    { page: 2, text: '二' }
  ]
  for (const change of [
    (p) => (p.digest = 'other'),
    (p) => (p.spans[0][1] = 3),
    (p) => (p.spans[0][2] = 2),
    (p) => (p.spans[1][0] = 100),
    (p) => (p.labels[p.spans[0][5]] = '字'.repeat(800))
  ]) {
    const plan = makePlan('d.pdf', pages, digest)
    change(plan)
    assert.throws(() => validatePlan('d.pdf', digest, bytes, plan, false), { status: 400 })
  }
})
