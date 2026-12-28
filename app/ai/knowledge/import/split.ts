import { HttpError } from '@/lib/http'
import { countDocumentChars, documentChunks, textBytes } from './limits.ts'

export type Section = { text: string; page?: number; paragraph?: number; headingPath?: string }
export type Chunk = {
  text: string
  prefix: string
  tableHeader?: string
  headingPath: string
  page: number | null
  paragraph: number | null
  startOffset: number
  endOffset: number
}

export function decodeText(bytes: Uint8Array) {
  if (bytes.length > textBytes) throw new HttpError(413, '文本须在 200 万字以内')
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new HttpError(400, '请使用 UTF-8 编码的文本')
  }
  if (!text.trim()) throw new HttpError(400, '文档内容为空')
  countDocumentChars(text)
  if (/\p{Cc}/u.test(text.replace(/[\t\r\n]/g, ''))) {
    throw new HttpError(400, '文档含二进制数据，请使用纯文本')
  }
  return text
}

// 保留原文，不统一换行符。提取的页、段落之间统一插入一个换行，预览也用这一规则。
export function sourceText(sections: Section[]) {
  return sections.map((section) => section.text).join('\n')
}

function linesOf(text: string) {
  return Array.from(text.matchAll(/([^\r\n]*)(?:\r\n|\r|\n|$)/g), (match) => ({
    start: match.index!,
    end: match.index! + match[1].length,
    value: match[1]
  }))
}

const navigation = /^[-*<>←→\s]*\[?(?:上一[篇章节页]|下一[篇章节页])(?:\]|[：:\s]|$)/
const footer =
  /^(?:第\s*\d+\s*页(?:\s*(?:\/|共)\s*\d+\s*页?)?|(?:copyright\s*(?:©\s*)?|©\s*|版权所有\s*)\d{4}(?:\s*[-–]\s*\d{4})?(?:\s+all rights reserved\.?)?)$/i
function tableDivider(line: string) {
  const cells = line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
  return cells.length > 1 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()))
}
const fence = /^\s*(`{3,}|~{3,})/
const encoder = new TextEncoder()
export const maxInputBytes = 2048

function splitSection(name: string, section: Section, offset: number, chunks: Chunk[], limit: number, plain = false) {
  const { text } = section
  const path: string[] = []
  const heading = () => section.headingPath ?? path.filter(Boolean).join(' › ')
  let start = -1
  let end = 0

  function append(from: number, until: number, structured = false, header = '') {
    const first = from
    // 超宽表格不能将整行列名重复写入每个片段。原表头仍完整留在原文中。
    const columns = Array.from(header)
    const tableHeader = columns.length > 600 ? columns.slice(0, 594).join('') + '…（已截短）' : header
    // UTF-8 字节数是保守的 token 上界。只裁剪拼接的检索前缀，正文继续拆分。
    const parts = [name, heading(), header].filter(Boolean)
    const prefix =
      parts
        .map((part) =>
          Array.from(part)
            .slice(0, Math.floor(240 / parts.length))
            .join('')
        )
        .join('\n') + '\n'
    const budget = maxInputBytes - encoder.encode(prefix).length
    while (from < until) {
      let pos = from,
        bytes = 0,
        count = 0,
        split = 0
      while (pos < until && count < 600) {
        const code = text.codePointAt(pos)!
        const char = String.fromCodePoint(code)
        bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4
        if (bytes > budget) break
        pos += char.length
        count++
        if (/[\r\n]/.test(char) || (!structured && count >= 360 && /[。！？.!?]/.test(char))) split = pos
      }
      if (!plain && pos < until && split > from && (structured || split - from > 240)) pos = split
      const body = text.slice(from, pos)
      if (body.trim()) {
        chunks.push({
          text: body,
          prefix,
          // 首段已有表头。后续片段单独携带列名，避免改变原文和位置。
          tableHeader: header && from >= first + header.length ? tableHeader : undefined,
          headingPath: heading(),
          startOffset: offset + from,
          endOffset: offset + pos,
          page: section.page ?? null,
          paragraph: section.paragraph ?? null
        })
        if (chunks.length > limit) throw new HttpError(413, `片段过多，请拆成多份文档（每份最多 ${limit} 段）`)
      }
      if (pos >= until) break
      const overlap = !structured && pos - from > 160 && !/[\r\n]$/.test(body)
      from = overlap ? pos - Array.from(body).slice(-80).join('').length : pos
    }
  }

  function flush() {
    if (start >= 0) append(start, end)
    start = -1
  }

  if (plain) return append(0, text.length)
  const lines = linesOf(text)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const marker = line.value.match(fence)?.[1]
    if (marker) {
      flush()
      const first = i
      while (++i < lines.length && !lines[i].value.trim().startsWith(marker)) {}
      append(lines[first].start, lines[Math.min(i, lines.length - 1)].end, true)
      continue
    }
    if (line.value.includes('|') && tableDivider(lines[i + 1]?.value ?? '')) {
      flush()
      i++
      while (lines[i + 1]?.value.includes('|')) i++
      append(line.start, lines[i].end, true, line.value)
      continue
    }
    const value = line.value.trim()
    if (navigation.test(value) || footer.test(value)) {
      flush()
      continue
    }
    const title = value.match(/^(#{1,6})\s+(.+)/)
    if (title) {
      flush()
      path.length = title[1].length
      path[path.length - 1] = Array.from(title[2]).slice(0, 180).join('')
    }
    if (!value) continue
    // 短段合并，保留原文中的空行。超过目标时优先在段落之间断开。
    if (start >= 0 && line.end - start > 600) flush()
    if (start < 0) start = line.start
    end = line.end
  }
  flush()
}

export function splitDocument(name: string, content: string | Section[]) {
  const chunks: Chunk[] = []
  const isText = typeof content === 'string'
  const sections = isText ? [{ text: content }] : content
  if (sections.some((section) => section.text.includes('\0'))) throw new HttpError(400, '文档含无效字符，请重新导出')
  function splitSections(plain: boolean) {
    let offset = 0
    for (const section of sections) {
      splitSection(name, section, offset, chunks, documentChunks, plain)
      offset += section.text.length + 1
    }
  }
  try {
    splitSections(false)
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 413) throw error
    // 标题或短段过密时按长度重切。PDF 仍然逐页切分，DOCX 记录片段起始段落。
    chunks.length = 0
    if (!isText && sections[0]?.paragraph != null) {
      splitSection(name, { text: sourceText(sections) }, 0, chunks, documentChunks, true)
      let index = 0
      let start = 0
      for (const chunk of chunks) {
        while (index + 1 < sections.length && start + sections[index].text.length <= chunk.startOffset) {
          start += sections[index].text.length + 1
          index++
        }
        // 合并段落时插入的换行没有对应段落，不能用它作为原文定位起点。
        if (chunk.startOffset < start) {
          chunk.text = chunk.text.slice(start - chunk.startOffset)
          chunk.startOffset = start
        }
        chunk.paragraph = sections[index].paragraph ?? null
        chunk.headingPath = sections[index].headingPath ?? ''
      }
    } else splitSections(true)
  }
  if (!chunks.length) throw new HttpError(400, '没有可建立索引的正文')
  return chunks
}

// 片段仅传位置及结构信息。服务端按原文提取内容，避免重叠区和长标题重复上传。
export function makePlan(name: string, content: string | Section[], digest: string) {
  const chunks = splitDocument(name, content)
  const dictionary = new Map<string, number>()
  function ref(value: string) {
    if (!dictionary.has(value)) dictionary.set(value, dictionary.size)
    return dictionary.get(value)!
  }
  // 固定顺序对应 validate-plan 中的元组。段落的标题已放入字典，原文只传一次。
  const spans = chunks.map((c) => [
    c.startOffset,
    c.endOffset,
    c.page,
    c.paragraph,
    ref(c.headingPath),
    ref(c.prefix),
    ref(c.tableHeader ?? '')
  ])
  return {
    digest,
    sections:
      typeof content === 'string' ? undefined : content.map(({ text, page, paragraph }) => ({ text, page, paragraph })),
    spans,
    labels: [...dictionary.keys()]
  }
}
