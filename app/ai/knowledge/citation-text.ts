import type { KnowledgeCitation } from './types.ts'

// 模型分片可能恰好截断反引号、围栏或引用。服务端编号和页面链接只处理代码以外的正文。
function createCitationTextMapper(transform: (text: string) => string) {
  let pending = ''
  let fence = ''
  let inline = ''
  let indent = 0
  let atStart = true
  let canIndent = true
  let indentedCode = false
  return (delta: string, end = false) => {
    const input = pending + delta
    pending = end ? '' : (input.match(/(?:\r|`+|~+|[\[〔【][KW网]?\d*)$/)?.[0] ?? '')
    const text = pending ? input.slice(0, -pending.length) : input
    let output = ''
    for (const part of text.split(/(`+|~+|\r?\n)/)) {
      if (!part) continue
      if (part === '\n' || part === '\r\n') {
        // 缩进代码可以接在空行或上一行缩进代码后，不能中断普通段落。
        canIndent = atStart || indentedCode
        atStart = true
        indentedCode = false
        indent = 0
        output += part
        continue
      }
      // 围栏前最多可以缩进三个空格，空格和闭合围栏也可能分批到达。
      if (atStart) {
        const whitespace = part.match(/^[ \t]*/)?.[0] ?? ''
        for (const char of whitespace) indent += char === '\t' ? 4 - (indent % 4) : 1
        if (whitespace.length === part.length) {
          output += part
          continue
        }
        indentedCode = !inline && !fence && canIndent && indent >= 4
      }
      const lineStart = atStart && indent < 4
      atStart = false
      if (indentedCode) {
        output += part
        continue
      }
      const ticks = part.startsWith('`')
      if (fence) {
        if (lineStart && part.startsWith(fence)) fence = ''
      } else if (inline) {
        if (part === inline) inline = ''
      } else if (lineStart && part.length >= 3 && (ticks || part.startsWith('~'))) {
        fence = part
      } else if (ticks) {
        inline = part
      } else {
        output += transform(part)
        continue
      }
      output += part
    }
    return output
  }
}

// 历史正文也可能跨文本块写完一个编号，代码示例仍按原样传给模型。
export function stripCitationNumbers(citations: { order: number }[] = [], web: { order: number }[] = []) {
  const markers = new Set([
    ...citations.map((item) => '〔' + item.order + '〕'),
    ...web.map((item) => '〔网' + item.order + '〕')
  ])
  return createCitationTextMapper((text) => text.replace(/〔网?\d+〕/g, (token) => (markers.has(token) ? '' : token)))
}

// 模型可能跨多个 token 写完 [K1]，编号只对正文生效。
export function citationStream(sources: { knowledge: Omit<KnowledgeCitation, 'order'>[]; web: WebSource[] }) {
  const webSources: WebSource[] = []
  const citations: KnowledgeCitation[] = []

  function stepWriter() {
    const pages = new Map(webSourcesForTurn(sources.web).map((page) => ['W' + page.order, page]))
    const chunks = new Map(sources.knowledge.map((item) => [item.ref, item]))
    if (!pages.size && !chunks.size) return (text: string) => text
    return createCitationTextMapper((text) => {
      return text.replace(/(?:\[|〔|【)([KW]\d+)(?:\]|〕|】)|〔(?:网\d+|\d{1,3})〕/g, (_token, ref: string) => {
        const page = pages.get(ref)
        if (page) {
          if (!webSources.includes(page)) webSources.push(page)
          return '〔网' + page.order + '〕'
        }
        const source = chunks.get(ref)
        if (!source) return '〔来源未核实〕'
        let record = citations.find((c) => c.ref === ref)
        if (!record) {
          const { documentId, versionId, chunkId, name, headingPath, page, paragraph } = source
          record = {
            ref,
            order: citations.length + 1,
            documentId,
            versionId,
            chunkId,
            name,
            headingPath,
            page,
            paragraph
          }
          citations.push(record)
        }
        return '〔' + record.order + '〕'
      })
    })
  }

  return {
    write: stepWriter(),
    citations,
    webSources,
    // 工具可在两步之间增加来源。按整轮核实编号，按最后一步的正文重新排列出处。
    startStep() {
      citations.length = 0
      webSources.length = 0
      this.write = stepWriter()
    }
  }
}

export type WebSource = { order: number; title: string; url: string }

export function webSourcesForTurn(sources?: WebSource[]): WebSource[] {
  if (!Array.isArray(sources)) return []
  const urls = new Set<string>()
  const orders = new Set<number>()
  return sources.flatMap((source) => {
    const url = source?.url
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return []
    // 只保存实际引用的网页，不能按数组下标补齐跳过的编号。
    const order = source.order
    if (!Number.isSafeInteger(order) || order < 1 || urls.has(url) || orders.has(order)) return []
    urls.add(url)
    orders.add(order)
    const title = typeof source.title === 'string' && source.title.trim()
    return [{ order, title: title || url, url }]
  })
}

export function linkCitations(
  text: string,
  citations: Pick<KnowledgeCitation, 'ref' | 'order'>[],
  web: Pick<WebSource, 'order'>[] = []
) {
  if (!citations.length && !web.length) return text
  const byOrder = new Map(citations.map((item) => [item.order, item.ref]))
  const link = createCitationTextMapper((prose) =>
    prose.replace(/〔(网?)([1-9]\d*)〕/g, (value, kind, order) => {
      if (kind === '网') {
        const source = web.find((item) => item.order === Number(order))
        return source ? `[${value}](#web-source-${source.order})` : value
      }
      const ref = byOrder.get(Number(order))
      return ref ? `[${value}](#source-${ref})` : value
    })
  )
  return link(text, true)
}
