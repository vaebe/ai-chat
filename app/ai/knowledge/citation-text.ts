// 模型分片可能恰好截断反引号、围栏或引用。服务端编号和页面链接只处理代码以外的正文。
export function createCitationTextMapper(transform: (text: string) => string) {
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
