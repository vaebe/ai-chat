import assert from 'node:assert/strict'
import { test } from 'node:test'
import { citationStream, linkCitations, webSourcesForTurn } from '../../app/ai/knowledge/citation-text.ts'

test('没有检索来源时，普通回答里的文号和变量原样返回', () => {
  const refs = citationStream({ knowledge: [], web: [] })
  const text = '按〔2026〕7 号文件，把 [K1] 改为 [K2]。'
  assert.equal(refs.write(text, true), text)
  assert.deepEqual(refs.citations, [])
  assert.deepEqual(refs.webSources, [])
})

test('同轮多次检索只链接确实存在的 K6、W7，重复引用不多列来源，缺号或伪造编号单独标记', () => {
  const sixth = { ref: 'K6', name: '手册', documentId: 'doc', chunkId: 'C', versionId: 'v2', headingPath: '待遇' }
  const seventh = { order: 7, url: 'https://example.org/7', title: '公开资料' }
  const refs = citationStream({ knowledge: [sixth], web: [seventh] })
  const text = ['依据[K', '6]、[W7]，重复[K6][W', '7]。错号[K1][W1][W07]〔1〕'].map((s) => refs.write(s)).join('')
  assert.equal(
    text,
    '依据〔1〕、〔网7〕，重复〔1〕〔网7〕。错号〔来源未核实〕〔来源未核实〕〔来源未核实〕〔来源未核实〕'
  )
  assert.deepEqual(refs.citations, [{ ...sixth, order: 1, page: undefined, paragraph: undefined }])
  assert.deepEqual(refs.webSources, [seventh])
  assert.equal(
    linkCitations(text, refs.citations, refs.webSources),
    '依据[〔1〕](#source-K6)、[〔网7〕](#web-source-7)，重复[〔1〕](#source-K6)[〔网7〕](#web-source-7)。错号〔来源未核实〕〔来源未核实〕〔来源未核实〕〔来源未核实〕'
  )
})

test('回放仅按本轮实际编号定位，过滤无效地址、重复网址和缺号，不限于一次搜索的六条', () => {
  const web = webSourcesForTurn([
    { url: 'https://example.org/unknown' },
    { url: 'https://example.org/second', title: '第二页', order: 2 },
    { url: 'https://', order: 3 },
    { url: 'https://example.org/seventh', order: 7 },
    { url: 'https://example.org/seventh', order: 8 }
  ])
  assert.deepEqual(
    web.map(({ order }) => order),
    [2, 7]
  )
  assert.equal(
    linkCitations('〔网1〕〔网2〕〔网7〕', [], web),
    '〔网1〕[〔网2〕](#web-source-2)[〔网7〕](#web-source-7)'
  )
})

const sources = {
  knowledge: [{ ref: 'K1', name: '手册' }],
  web: [{ order: 1, url: 'https://example.org', title: '网页' }]
}

test('有检索来源时，跨分片的四位年份保留原文，伪造的短编号和明确的来源标记仍需核实', () => {
  const refs = citationStream(sources)
  const text = ['国办发〔20', '26〕7号[K', '1]〔123〕〔网2026〕[K2026][W2026]'].map((s) => refs.write(s)).join('')
  assert.equal(text, '国办发〔2026〕7号〔1〕〔来源未核实〕〔来源未核实〕〔来源未核实〕〔来源未核实〕')
  assert.equal(
    linkCitations(text, refs.citations),
    '国办发〔2026〕7号[〔1〕](#source-K1)〔来源未核实〕〔来源未核实〕〔来源未核实〕〔来源未核实〕'
  )
})

test('正文内带前导零的四位数字在回放时不能误链接到同号来源', () => {
  const refs = citationStream(sources)
  const text = refs.write('编号〔0001〕见[K1]', true)
  assert.equal(linkCitations(text, refs.citations), '编号〔0001〕见[〔1〕](#source-K1)')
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
  const refs = citationStream(sources)
  const stream = (text) => [...text].map((char) => refs.write(char)).join('')
  assert.equal(stream(code + '\n'), code + '\n')
  assert.equal(refs.citations.length, 0)
  assert.equal(refs.webSources.length, 0)
  const after = stream('正文[K1]网页[W1]') + refs.write('', true)
  assert.equal(after, '正文〔1〕网页〔网1〕')
  assert.equal(refs.citations.length, 1)
  assert.deepEqual(refs.webSources, sources.web)
  const linked = linkCitations(code + '\n' + after, refs.citations, [{ order: 1 }])
  assert.equal(linked, code + '\n正文[〔1〕](#source-K1)网页[〔网1〕](#web-source-1)')
})

test('空行后缩进代码不改写、不计为引用，恢复普通段落时继续编号', () => {
  for (const indent of ['    ', '\t', '  \t']) {
    const code = '示例\n\n' + indent + 'map[K1]\n' + indent + 'map[W1] 〔1〕\n\n'
    for (const parts of [[code], [...code]]) {
      const refs = citationStream(sources)
      const out = parts.map((s) => refs.write(s)).join('')
      assert.equal(out, code)
      assert.equal(refs.citations.length, 0)
      assert.equal(refs.webSources.length, 0)
      assert.equal(refs.write('正文[K1]', true), '正文〔1〕')
      assert.equal(linkCitations(code + '正文〔1〕', refs.citations), code + '正文[〔1〕](#source-K1)')
    }
  }
})
