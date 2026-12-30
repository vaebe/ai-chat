import './paths.mjs'
import { hash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pdfSample } from './file-samples.mjs'

const { pdfPages, mergePdfPages } = await import('@/app/ai/knowledge/import/pdf')
const { makePlan } = await import('@/app/ai/knowledge/import/split')
const { validatePlan, validateRecognition } = await import('@/app/api/knowledge/uploads/validate-plan')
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

test('自动补页整页替换并保留空页和原始页码，不改变重试时的本地文字', () => {
  const inspection = {
    pageCount: 4,
    pages: [
      { page: 1, text: '封面' },
      { page: 2, text: '缺图' },
      { page: 3, text: '' },
      { page: 4, text: '旧文字' }
    ],
    needsRecognition: [
      { page: 2, reason: '存在未提取的图文' },
      { page: 4, reason: '文字层含乱码' }
    ]
  }
  const selected = [
    { page: 1, text: '完整图文' },
    { page: 2, text: '' }
  ]
  const merged = mergePdfPages(inspection, selected)
  assert.deepEqual(merged, [
    { page: 1, text: '封面' },
    { page: 2, text: '完整图文' },
    { page: 3, text: '' },
    { page: 4, text: '' }
  ])
  assert.equal(inspection.pages[1].text, '缺图')
  assert.throws(() => mergePdfPages(inspection, selected.slice(0, 1)), /缺页/)
  assert.throws(() => mergePdfPages(inspection, selected.toReversed()), /页码/)
})

test('确认分片时按原页码核对识别正文，拒绝未识别、缺页或错位的结果', () => {
  const selection = { pageCount: 3, pages: [2, 3] }
  const merged = [
    { page: 1, text: '本地文字' },
    { page: 2, text: '图文' },
    { page: 3, text: '' }
  ]
  validateRecognition(merged, selection, ['图文', ''])
  validateRecognition(merged, null, ['本地文字', '图文', ''])
  for (const invalid of [undefined, ['图文'], ['', '图文'], ['错误', '']])
    assert.throws(() => validateRecognition(merged, selection, invalid), { status: 400 })
  assert.throws(() => validateRecognition(merged.slice(0, 2), selection, ['图文', '']), { status: 400 })
})

test('云端还未接收原件时，刷新重选文件需要重新签发，当前标签页已上传则直接继续', async () => {
  const { canReuseCloudUpload } = await import('@/app/api/knowledge/versions')
  assert.equal(canReuseCloudUpload(undefined, null), false)
  assert.equal(canReuseCloudUpload(undefined, null, true), true)
  assert.equal(canReuseCloudUpload({ jobId: 'job', staged: false }, null), true)
  assert.equal(canReuseCloudUpload({ jobId: null, staged: true }, null), true)
  for (const uploadedInTab of [false, true]) {
    assert.throws(() => canReuseCloudUpload({ jobId: null, staged: false }, null, uploadedInTab), { status: 409 })
  }
})

test('云端识别终态失败时保留原额度来源，未返回点数与实际消耗零点分开显示', async () => {
  const { CloudParseError } = await import('@/app/api/knowledge/uploads/cloud')
  const { HttpError } = await import('@/lib/http')
  const error = new HttpError(400, '解析缺页')
  assert.deepEqual(new CloudParseError(error, 'personal', null).usage, { source: 'personal', credits: null })
  assert.deepEqual(new CloudParseError(error, 'site', 0).usage, { source: 'site', credits: 0 })
})

test('云端已发送但尚未收到任务号，上传过期后仍不引导重新上传或重试', async () => {
  const { progress } = await import('@/app/api/knowledge/versions')
  const version = {
    preparation: 'worker-cloud',
    status: 'uploading',
    uploaded: false,
    cloudBlocked: true,
    uploadUntil: new Date(0)
  }
  const state = progress(version)
  assert.equal(state.retryCloud, undefined)
  assert.equal(state.canReplace, false)
  assert.match(state.error, /核对/)
  assert.doesNotMatch(state.error, /重新|重试/)
})
