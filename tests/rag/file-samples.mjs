import './paths.mjs'
import { strToU8, zipSync } from 'fflate'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { getDocument, OPS, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs'

const { readPages } = await import('@/app/ai/knowledge/import/browser-pdf')
const { pdfPages, textOptions } = await import('@/app/ai/knowledge/import/pdf')
const { pluginFor, validateUpload } = await import('@/app/ai/knowledge/import/formats')

export async function readSample(name, bytes) {
  validateUpload(name, bytes.byteLength)
  const plugin = pluginFor(name)
  if (plugin.output !== 'pages') return plugin.read(new File([bytes], name), 'browser')
  const assets = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  const task = getDocument({
    ...textOptions,
    cMapUrl: assets + '/cmaps/',
    standardFontDataUrl: assets + '/standard_fonts/',
    useWorkerFetch: false,
    data: new Uint8Array(bytes),
    verbosity: VerbosityLevel.ERRORS
  })
  return pdfPages((await readPages(task, OPS)).pages)
}

// 四行点阵字母 PDF，只有黑白像素，没有可提取的文字层。
const scanDrawing =
  'q 144 0 0 252 40 460 cm BI /W 16 /H 28 /CS /G /BPC 1 /D [1 0] /F /AHx ID\n' +
  'e73c94a0e4b884a0872000000000'.repeat(4) +
  '>\nEI Q\n'

// 在内存中生成包含真实页树、内容流、交叉引用表的 PDF。
export function pdfSample(pages = ['First page', 'Second page']) {
  const chinese = pages.some((text) => /\p{Script=Han}/u.test(text))
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => 4 + 2 * i + ' 0 R').join(' ')}] /Count ${pages.length} >>`,
    chinese
      ? `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H
       /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light
       /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>] >>`
      : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  for (const text of pages) {
    const lines = text
      .split('\n')
      .map((line) => (chinese ? '<' + Buffer.from(line, 'utf16le').swap16().toString('hex') + '>' : '(' + line + ')'))
    const content = text ? 'BT /F1 11 Tf 14 TL 40 750 Td ' + lines.join(' Tj T* ') + ' Tj ET' : scanDrawing
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`
    )
  }
  return pdfFromObjects(objects)
}

function pdfFromObjects(objects) {
  let pdf = '%PDF-1.4\n'
  const xref = ['0000000000 65535 f ']
  objects.forEach((object, i) => {
    xref.push(String(pdf.length).padStart(10, '0') + ' 00000 n ')
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`
  })
  const start = pdf.length
  pdf += `xref\n0 ${xref.length}\n${xref.join('\n')}\ntrailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
  return strToU8(pdf)
}

export function docxSample(texts = ['使用手册', '检索规则', '最多返回六条结果。'], extra = {}) {
  const paragraphs = texts
    .map((text, i) => {
      const style = i < 2 ? `<w:pPr><w:pStyle w:val="Heading${i + 1}"/></w:pPr>` : ''
      return `<w:p>${style}<w:r><w:t>${text}</w:t></w:r></w:p>`
    })
    .join('')
  return zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    </Types>`),
    '_rels/.rels': strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`
    ),
    'word/_rels/document.xml.rels':
      strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://example.org/"/>
    </Relationships>`),
    ...extra
  })
}
