import assert from 'node:assert/strict'
import { test } from 'node:test'
import { citationStream, linkCitations, webSourcesForTurn } from '../../app/ai/knowledge/citation-text.ts'

test('回放过滤无效网页，保留旧记录原位置和已保存的独立编号', () => {
  const web = webSourcesForTurn([
    { url: 'https://' },
    { url: 'https://example.org/second', title: '第二页' },
    { url: 'https://example.org/sixth', order: 6 }
  ])
  assert.deepEqual(
    web.map(({ order }) => order),
    [2, 6]
  )
  assert.equal(
    linkCitations('〔网1〕〔网2〕〔网6〕', [], web),
    '〔网1〕[〔网2〕](#web-source-2)[〔网6〕](#web-source-6)'
  )
})

test('代码和引用跨分片到达时，服务端与页面只处理正文编号', () => {
  const code = [
    '示例 `map[K1]` 与 ``foo`[K9]``。',
    '```ts',
    'const val = obj[W1] // 〔1〕',
    '```',
    '  ~~~',
    '数组[K1]〔网1〕',
    '  ~~~'
  ].join('\n')
  const refs = citationStream([{ ref: 'K1', name: '手册' }], 1)
  const stream = (text) => [...text].map((char) => refs.write(char)).join('')
  assert.equal(stream(code + '\n'), code + '\n')
  assert.equal(refs.invalid, false)
  assert.equal(refs.citations.length, 0)
  assert.equal(refs.citedPages.size, 0)
  const after = stream('正文[K1]网页[W1]') + refs.write('', true)
  assert.equal(after, '正文〔1〕网页〔网1〕')
  assert.equal(refs.citations.length, 1)
  assert.deepEqual([...refs.citedPages], [1])
  const linked = linkCitations(code + '\n' + after, refs.citations, [{ order: 1 }])
  assert.equal(linked, code + '\n正文[〔1〕](#source-K1)网页[〔网1〕](#web-source-1)')
})

test('空行后缩进代码不改写、不计为引用，恢复普通段落时继续编号', () => {
  for (const indent of ['    ', '\t', '  \t']) {
    const code = '示例\n\n' + indent + 'map[K1]\n' + indent + 'map[W1] 〔1〕\n\n'
    for (const parts of [[code], [...code]]) {
      const refs = citationStream([{ ref: 'K1', name: '手册' }], 1)
      const out = parts.map((s) => refs.write(s)).join('')
      assert.equal(out, code)
      assert.equal(refs.citations.length, 0)
      assert.equal(refs.citedPages.size, 0)
      assert.equal(refs.write('正文[K1]', true), '正文〔1〕')
      assert.equal(linkCitations(code + '正文〔1〕', refs.citations), code + '正文[〔1〕](#source-K1)')
    }
  }
})
