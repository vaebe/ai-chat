import './offline.mjs'

const { readPages } = await import('@/app/ai/knowledge/import/browser-pdf')
const { pdfPages, textOptions } = await import('@/app/ai/knowledge/import/pdf')
const { pluginFor, validateUpload } = await import('@/app/ai/knowledge/import/formats')

// Node 没有浏览器专用 Worker。仅替换 PDF.js 加载方式，文字提取和切点使用产品代码。
export async function readSample(name, bytes) {
  validateUpload(name, bytes.byteLength)
  const plugin = pluginFor(name)
  if (plugin.output !== 'pages') return plugin.read(new File([bytes], name), 'browser')
  const { getDocument, OPS, VerbosityLevel } = await import('./pdfjs-node.mjs')
  const task = getDocument({
    ...textOptions,
    data: new Uint8Array(bytes),
    verbosity: VerbosityLevel.ERRORS
  })
  return pdfPages((await readPages(task, OPS)).pages)
}
import { strToU8, zipSync } from 'fflate'
import { deflateSync } from 'node:zlib'

// 四行点阵字母 PDF，只有黑白像素，没有可提取的文字层。
export const scanDrawing =
  'q 144 0 0 252 40 460 cm BI /W 16 /H 28 /CS /G /BPC 1 /D [1 0] /F /AHx ID\n' +
  'e73c94a0e4b884a0872000000000'.repeat(4) +
  '>\nEI Q\n'

// 把带字的页面真正栅格化成灰度扫描图。新页面只会读到另外叠加的文字层。
export async function rasterDrawing(drawing) {
  const { getDocument } = await import('./pdfjs-node.mjs')
  const task = getDocument({ ...textOptions, data: pdfSample([{ drawing }]) })
  try {
    const doc = await task.promise
    const page = await doc.getPage(1)
    const viewport = page.getViewport({ scale: 2 })
    const { width, height } = viewport
    const { canvas, context } = doc.canvasFactory.create(width, height)
    await page.render({ canvas, viewport }).promise
    const pixels = context.getImageData(0, 0, width, height).data
    const gray = Buffer.alloc(width * height)
    for (let i = 0; i < gray.length; i++) gray[i] = pixels[4 * i]
    return (
      `q 612 0 0 792 0 0 cm BI /W ${width} /H ${height} /CS /G /BPC 8 /F [/AHx /Fl] ID\n` +
      deflateSync(gray).toString('hex') +
      '>\nEI Q\n'
    )
  } finally {
    await task.destroy()
  }
}

// 在内存中生成包含真实页树、内容流、交叉引用表的 PDF。
export function pdfSample(pages = ['First page', 'Second page'], image = '') {
  // 字符串沿用旧样本约定，空串表示扫描页。对象可独立指定文字和绘制内容，{} 是真空白页。
  const sheets = pages.map((page) =>
    typeof page === 'string' ? { text: page, drawing: page ? image : image + scanDrawing } : page
  )
  const chinese = sheets.some(({ text }) => /\p{Script=Han}/u.test(text))
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => 4 + 2 * i + ' 0 R').join(' ')}] /Count ${pages.length} >>`,
    chinese
      ? `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H
       /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light
       /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>] >>`
      : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  for (const { text = '', drawing = '' } of sheets) {
    const lines = text
      .split('\n')
      .map((line) => (chinese ? '<' + Buffer.from(line, 'utf16le').swap16().toString('hex') + '>' : '(' + line + ')'))
    const content = drawing + '\n' + (text ? 'BT /F1 11 Tf 14 TL 40 750 Td ' + lines.join(' Tj T* ') + ' Tj ET' : '')
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`
    )
  }
  return pdfFromObjects(objects)
}

export function pdfFromObjects(objects) {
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
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://offline.invalid/"/>
    </Relationships>`),
    ...extra
  })
}

// 500 页中文图文样本。每页有独立文字流和一张灰度图，不依赖外部文件。
export function bookSample() {
  const pages = Array.from({ length: 500 }, (_, n) =>
    [
      '手册章节编号' + (n + 1),
      ...Array(35).fill('编写说明时需要记录每个步骤，避免重复操作。完成处理后可以核对原始页码。')
    ].join('\n')
  )
  const image = 'q 128 0 0 80 40 40 cm BI /W 128 /H 80 /CS /G /BPC 8 /F /AHx ID\n' + 'f0e0'.repeat(5120) + '>\nEI Q\n'
  return pdfSample(pages, image)
}
