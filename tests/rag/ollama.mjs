// 只用本机已安装的向量模型和固定虚构文本。此文件不随离线单测自动运行。
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { tokenize } from '../../app/ai/knowledge/search/profile.ts'
import { retrieve } from '../../app/ai/knowledge/search/retrieval.ts'

const model = 'qwen3-embedding:4b'
async function embed(input) {
  const response = await new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: 11434,
        path: '/api/embed',
        method: 'POST',
        agent: false,
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(120000)
      },
      (res) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (part) => {
          data += part
        })
        res.on('error', reject)
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error('本机 Ollama 未返回向量，HTTP ' + res.statusCode))
          try {
            resolve(JSON.parse(data))
          } catch (error) {
            reject(error)
          }
        })
      }
    )
    req.on('error', reject)
    req.end(JSON.stringify({ model, input, truncate: false, keep_alive: '1m' }))
  })
  assert.equal(response.embeddings.length, input.length)
  return response.embeddings.map((vector) => {
    const norm = Math.hypot(...vector)
    assert.ok(Number.isFinite(norm) && norm > 0)
    return vector.map((n) => n / norm)
  })
}

const docs = [
  ['联网手册.md', '联网工具', '每次搜索最多返回 6 条公开网页的标题、链接和摘要。'],
  ['抓取指南.md', '读取网页', '一次可读取 1～20 个公开网页。部分网页打不开时返回其余页面和失败原因。'],
  ['旧版说明.md', '导出限制', '旧版每次只能导出 10 份报告。'],
  ['新版说明.md', '导出限制', '新版每次可导出 30 份报告。'],
  ['排障指南.txt', '连接异常', '遇到连接错误 E-204 时，先检查代理是否启用。'],
  ['附件管理.txt', '图片大小', '头像最大为 2 MiB，支持 PNG 和 JPEG。'],
  ['备份说明.txt', '备份频率', '系统每天凌晨只保留一次增量备份。']
]
const vectors = await embed(docs.map((d) => d.join('\n')))
const corpus = docs.map(([name, headingPath, text], i) => ({
  name,
  headingPath,
  text,
  chunkId: 'c' + i,
  documentId: 'd' + i,
  versionId: 'v' + i,
  vector: vectors[i]
}))
const dot = (a, b) => a.reduce((sum, n, i) => sum + n * b[i], 0)
let calls = 0
const services = {
  corpus: async () => ({ status: 'ready', documents: corpus.map((c) => ({ id: c.documentId, name: c.name })) }),
  async embed(_, text) {
    calls++
    const [vector] = await embed([text])
    assert.equal(vector.length, vectors[0].length)
    return vector
  },
  async candidates({ terms, vector, documentId }) {
    // 用词项重叠模拟数据库关键词排序，向量和问题相似度来自本机 Ollama。
    const rows = corpus
      .filter((c) => !documentId || c.documentId === documentId)
      .map((c) => {
        const words = new Set(tokenize([c.name, c.headingPath, c.text].join(' ')))
        return { ...c, score: dot(c.vector, vector), keywordScore: terms.filter((term) => words.has(term)).length }
      })
    const semantic = rows.toSorted((a, b) => b.score - a.score)
    const lexical = rows.filter((c) => c.keywordScore > 0).toSorted((a, b) => b.keywordScore - a.keywordScore)
    return rows.map((c) => ({
      ...c,
      vectorRank: semantic.indexOf(c) + 1,
      keywordRank: lexical.indexOf(c) + 1 || undefined
    }))
  }
}
const cases = [
  ['一次能抓取多少个网址？如果有些打不开呢？', ['d1']],
  ['那搜索一次返回几条？', ['d0'], { text: '联网工具可以读取几个网页？', titles: ['联网手册.md'] }],
  ['遇到 E-204 怎么办？', ['d4']],
  ['比较《旧版说明》和《新版说明》的报告导出限制。', ['d2', 'd3']],
  ['公司年假有几天？', []]
]
console.log('本机模型', model, '维度', vectors[0].length, '样本文档', docs.length)
let hits = 0
for (const [query, expected, previous] of cases) {
  const result = await retrieve(
    { userId: 'fixture', baseIds: ['test'], requestId: String(calls), query, previous },
    services
  )
  const selected = result.selected.map((s) => s.documentId)
  if (expected.length && expected.every((id) => selected.includes(id))) hits++
  console.log(query, '入选', selected, '最高相似度', Math.max(...result.report.items.map((s) => s.score)).toFixed(3))
}
assert.equal(calls, cases.length)
console.log(
  '有答案题前五段覆盖',
  hits,
  '/',
  cases.filter((c) => c[1].length).length,
  '无答案题只观察候选，不验证模型拒答。'
)
