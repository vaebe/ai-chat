import { unzipSync } from 'fflate'
import { DOMParser, onErrorStopParsing } from '@xmldom/xmldom'
import { HttpError } from '@/lib/http'
import { countDocumentChars } from './limits.ts'
import type { Section } from './split.ts'

function headingLevel(name: string) {
  return Number(name.match(/^(?:heading|标题)\s*([1-9])$/i)?.[1] ?? 0)
}

export function readDocx(bytes: Uint8Array) {
  const supported = new Set(['word/document.xml', 'word/styles.xml', '[Content_Types].xml'])
  const seen = new Set<string>()
  let expanded = 0
  const entries = unzipSync(bytes, {
    filter({ name, originalSize }) {
      if (/vbaProject\.bin$/i.test(name)) throw new HttpError(400, '不支持包含宏的文档')
      if (!supported.has(name)) return false
      if (seen.has(name)) throw new Error('duplicate part')
      seen.add(name)
      expanded += originalSize
      if (originalSize > 8 * 1024 * 1024 || expanded > 12 * 1024 * 1024)
        throw new HttpError(413, 'DOCX 解压后过大，请拆分文档')
      return true
    }
  })
  const xml = (name: string) => {
    if (!entries[name]) throw new Error('invalid package')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(entries[name])
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('invalid XML declaration')
    return new DOMParser({ onError: onErrorStopParsing }).parseFromString(text, 'application/xml')
  }
  const types = xml('[Content_Types].xml')
  const contentType = Array.from(types.getElementsByTagNameNS('*', 'Override')).find(
    (node) => node.getAttribute('PartName') === '/word/document.xml'
  )
  if (
    contentType?.getAttribute('ContentType') !==
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
  ) {
    throw new Error('invalid main part')
  }
  const document = xml('word/document.xml')
  const namespace = document.documentElement?.namespaceURI
  if (!namespace || document.documentElement?.localName !== 'document') throw new Error('invalid document')
  // Word 的中文本地化样式 ID 可能只有数字，需按 styles.xml 的名称或大纲级别识别。
  const headings = new Map<string, number>()
  if (entries['word/styles.xml']) {
    const styles = xml('word/styles.xml').getElementsByTagNameNS(namespace, 'style')
    for (const style of Array.from(styles)) {
      const id = style.getAttributeNS(namespace, 'styleId')
      if (!id) continue
      const name = style.getElementsByTagNameNS(namespace, 'name')[0]?.getAttributeNS(namespace, 'val')
      const outline = style.getElementsByTagNameNS(namespace, 'outlineLvl')[0]?.getAttributeNS(namespace, 'val')
      const level = outline && /^[0-8]$/.test(outline) ? Number(outline) + 1 : headingLevel(name ?? '')
      if (level) headings.set(id, level)
    }
  }
  const paragraphs = document.getElementsByTagNameNS(namespace, 'p')
  const sections: Section[] = []
  const path: string[] = []
  let length = 0
  for (let i = 0; i < paragraphs.length; i++) {
    const paragraph = paragraphs[i]
    const nodes = paragraph.getElementsByTagNameNS(namespace, '*')
    let text = '',
      level = 0
    for (let j = 0; j < nodes.length; j++) {
      const node = nodes[j]
      if (node.localName === 'pStyle') {
        const style = node.getAttributeNS(namespace, 'val') ?? ''
        level = headings.get(style) ?? headingLevel(style)
      }
      if (node.localName === 'outlineLvl') {
        const outline = Number(node.getAttributeNS(namespace, 'val'))
        if (Number.isInteger(outline) && outline >= 0 && outline < 9) level = outline + 1
      }
      if (node.localName === 't') text += node.textContent ?? ''
      if (node.localName === 'tab') text += '\t'
      if (node.localName === 'br' || node.localName === 'cr') text += '\n'
    }
    if (!text.trim()) continue
    length = countDocumentChars(text, length)
    if (level) {
      path.length = level
      path[level - 1] = Array.from(text.slice(0, 360)).slice(0, 180).join('')
    }
    sections.push({ text, paragraph: i + 1, headingPath: path.filter(Boolean).join(' › ') })
  }
  if (!sections.length) throw new HttpError(400, 'DOCX 没有可提取的文字')
  return sections
}
