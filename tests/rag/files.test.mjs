import './paths.mjs'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { test } from 'node:test'
import { readSample, pdfSample, docxSample } from './file-samples.mjs'

const { validateUpload } = await import('@/app/ai/knowledge/import/formats')
const { pdfBytes } = await import('@/app/ai/knowledge/import/limits')
const { sourceText, splitDocument, makePlan } = await import('@/app/ai/knowledge/import/split')
const { validatePlan } = await import('@/app/ai/knowledge/import/server/validate-plan')

test('真实 PDF 页码与 DOCX 标题和段落定位，预览偏移指向同一处原文', async () => {
  const pdf = await readSample('manual.pdf', pdfSample())
  assert.deepEqual(pdf, [
    { page: 1, text: 'First page' },
    { page: 2, text: 'Second page' }
  ])
  assert.deepEqual(await readSample('手册.pdf', pdfSample(['中文手册', '第二页'])), [
    { page: 1, text: '中文手册' },
    { page: 2, text: '第二页' }
  ])
  const docx = await readSample('说明.docx', docxSample())
  assert.deepEqual(docx[2], { headingPath: '使用手册 › 检索规则', paragraph: 3, text: '最多返回六条结果。' })
  for (const sections of [pdf, docx]) {
    const text = sourceText(sections)
    const chunks = splitDocument('文件', sections)
    for (const c of chunks) assert.equal(text.slice(c.startOffset, c.endOffset), c.text)
    assert.equal(chunks.at(-1).paragraph ?? chunks.at(-1).page, sections.length)
  }
})

test('扫描件、损坏文件、加密 Office、宏及大小超限均拒绝', async () => {
  await assert.rejects(readSample('scan.pdf', pdfSample([''])), /扫描件/)
  await assert.rejects(readSample('bad.pdf', Buffer.from('%PDF-1.7\nbroken')), /损坏/)
  await assert.rejects(readSample('bad.docx', Buffer.from('PK')), /损坏/)
  await assert.rejects(readSample('password.docx', Uint8Array.of(208, 207, 17, 224)), /加密/)
  assert.throws(() => validateUpload('large.pdf', pdfBytes + 1), { status: 413 })
  await assert.rejects(readSample('large.docx', docxSample(['a'.repeat(2_000_001)])), { status: 413 })
  await assert.rejects(
    readSample('macro.docx', docxSample(undefined, { 'word/vbaProject.bin': Uint8Array.of(0) })),
    /宏/
  )
})

test('Word 中文数字样式与空段落保留原来的段落编号，外部实体声明被拒绝', async () => {
  const namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const styles = Buffer.from(`<w:styles xmlns:w="${namespace}"><w:style w:styleId="42">
    <w:name w:val="标题 1"/></w:style></w:styles>`)
  const main = Buffer.from(`<w:document xmlns:w="${namespace}"><w:body>
    <w:p><w:pPr><w:pStyle w:val="42"/></w:pPr><w:r><w:t>课程</w:t></w:r></w:p>
    <w:p/><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:body></w:document>`)
  const bytes = docxSample([], { 'word/styles.xml': styles, 'word/document.xml': main })
  const sections = await readSample('课程.docx', bytes)
  assert.deepEqual(sections.at(-1), { text: '正文', paragraph: 3, headingPath: '课程' })
  const invalid = Buffer.concat([Buffer.from('<!DOCTYPE document SYSTEM "https://example.org/">'), main])
  await assert.rejects(readSample('课程.docx', docxSample([], { 'word/document.xml': invalid })), /损坏/)
})

test('DOCX 允许 200 万个 Unicode 码点并保留段落位置，超过一字拒绝', async (t) => {
  const text = '𠀀' + '常用字'.repeat(99) + '甲乙'
  const paragraphs = Array(6666).fill(text)
  paragraphs.push('字'.repeat(200))
  const bytes = docxSample(paragraphs)
  const parsed = await readSample('长文.DOCX', bytes)
  const chunks = splitDocument('长文.DOCX', parsed)
  assert.ok(chunks.length > 4096)
  assert.equal(chunks.at(-1).paragraph, paragraphs.length)
  const full = sourceText(parsed)
  for (const c of chunks) assert.ok(c.text === full.slice(c.startOffset, c.endOffset))
  t.diagnostic(JSON.stringify({ bytes: bytes.length, paragraphs: parsed.length, chunks: chunks.length }))
  await assert.rejects(readSample('超长.docx', docxSample(['字'.repeat(2_000_000), '𠀀'])), { status: 413 })
})

test('DOCX 密集短段重切后仍能按片段起点定位原段落', () => {
  const paragraphs = Array.from({ length: 12_001 }, (_, index) => ({
    text: '四个字呀',
    paragraph: index + 1,
    headingPath: '章节'
  }))
  const chunks = splitDocument('短段.docx', paragraphs)
  const text = sourceText(paragraphs)
  assert.ok(chunks.length < 12000)
  for (const c of chunks) {
    assert.equal(text.slice(c.startOffset, c.endOffset), c.text)
    assert.equal(c.headingPath, '章节')
    assert.equal(c.paragraph, Math.floor((c.startOffset + 1) / 5) + 1)
  }
})

test('稠密 DOCX 本地按段、云端按页重切均可通过服务端原文定位校验', async () => {
  const name = '密集.docx'
  const bytes = docxSample(Array.from({ length: 12001 }, (_, i) => String(i).padStart(10, '0')))
  const digest = hash('sha256', bytes)
  const sections = await readSample(name, bytes)
  const { chunks } = validatePlan(name, digest, bytes, makePlan(name, sections, digest), false)
  const body = sourceText(sections)
  for (const chunk of chunks) {
    assert.equal(body.slice(chunk.startOffset, chunk.endOffset), chunk.text)
    assert.notEqual(body[chunk.startOffset], '\n')
    assert.equal(chunk.paragraph, 1 + Math.floor(chunk.startOffset / 11))
  }
  const pages = Array.from({ length: 12 }, (_, i) => ({ page: i + 1, text: '# title\n'.repeat(1001) }))
  const result = validatePlan(name, digest, bytes, makePlan(name, pages, digest), true)
  assert.deepEqual(
    [...new Set(result.chunks.map((c) => c.page))],
    pages.map((p) => p.page)
  )
})
