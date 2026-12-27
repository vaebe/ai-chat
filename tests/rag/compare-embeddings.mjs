// 默认只校验题库和计分逻辑。显式传 --live 才向 Gateway 发送虚构的测试文本。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { parseEnv } from 'node:util'
import { createGateway } from '@ai-sdk/gateway'
import { embedMany } from 'ai'
import { passages, questions } from './embedding-cases.mjs'

const ids = Object.keys(passages)
const cases = Object.entries(questions).flatMap(([group, entries]) =>
  entries.map(([text, ...expected], i) => ({ name: group + (i + 1), text, expected }))
)
assert.equal(cases.length, 30)
assert.equal(new Set(cases.map((q) => q.text)).size, cases.length)
for (const { name, expected } of cases) {
  assert.equal(new Set(expected).size, name.startsWith('无答案') ? 0 : name.startsWith('跨文档') ? 2 : 1)
  for (const id of expected) assert.ok(ids.includes(id), name)
}

function normalize(vector, size) {
  assert.equal(vector.length, size, '实际返回维度与请求不符')
  const norm = Math.hypot(...vector)
  assert.ok(Number.isFinite(norm) && norm > 0, '无效向量')
  return vector.map((v) => v / norm)
}

function rank(docs, query) {
  return docs
    .map((vector, i) => ({ id: ids[i], score: vector.reduce((sum, v, j) => sum + v * query[j], 0) }))
    .sort((a, b) => b.score - a.score)
}

// 按最后一份必需证据的位置计分，避免比较题只找到一边也算成功。
function coverage(ranked, expected) {
  if (!expected.length) return null
  const positions = expected.map((id) => ranked.findIndex((item) => item.id === id) + 1)
  return positions.includes(0) ? Infinity : Math.max(...positions)
}

const sample = rank(
  [
    [0, 1],
    [1, 0]
  ],
  normalize([3, 4], 2)
)
assert.equal(sample[0].score, 0.8)
assert.equal(coverage(sample, [ids[0], ids[1]]), 2)
assert.equal(coverage(sample, [ids[0], ids[2]]), Infinity)
assert.equal(coverage(sample, []), null)

const modelId = 'google/gemini-embedding-001'
const selected = process.argv.slice(2).filter((arg) => arg !== '--live')
assert.ok(selected.length === 0 || (selected.length === 1 && ['768', '1536'].includes(selected[0])))
const sizes = selected.length ? [Number(selected[0])] : [768, 1536]
const price = 0.15 / 1_000_000
const inputs = (ids.length + cases.length) * sizes.length
const ceiling = inputs * 2048 * price
assert.ok(ceiling < 0.05)
console.log({ passages: ids.length, questions: cases.length, inputs, ceilingUSD: ceiling })

async function compare() {
  const apiKey = process.env.AI_GATEWAY_API_KEY || parseEnv(readFileSync('.env', 'utf8')).AI_GATEWAY_API_KEY
  assert.ok(apiKey, '缺少 AI_GATEWAY_API_KEY')
  const gateway = createGateway({ apiKey })
  console.log('核对模型价格')
  const catalog = await fetch('https://ai-gateway.vercel.sh/v1/models', { signal: AbortSignal.timeout(15000) })
  assert.ok(catalog.ok, '无法核对价格')
  const model = (await catalog.json()).data.find((m) => m.id === modelId)
  assert.ok(model?.type === 'embedding' && Number(model.pricing.input) === price, '模型或价格有变化')
  // 余额接口不区分免费和购买额度，运行前需确认所用团队的计费方式。
  console.log('核对可用额度')
  const { balance } = await gateway.getCredits()
  assert.ok(Number(balance) >= ceiling, 'Gateway 余额不足')
  console.log('开始向量化')

  let nextBatch = 0
  for (const dimensions of sizes) {
    let tokens = 0
    let requests = 0
    async function vectors(texts, taskType) {
      const result = []
      for (let i = 0; i < texts.length; i += 16) {
        // 仅控制这份实验的速度。实际产品按网关响应调度，导入和提问共用额度。
        if (nextBatch > Date.now()) await delay(nextBatch - Date.now())
        const values = texts.slice(i, i + 16)
        const batch = await embedMany({
          model: gateway.embeddingModel(modelId),
          dimensions,
          values,
          providerOptions: { google: { taskType }, gateway: { only: ['google'] } },
          maxRetries: 0,
          maxParallelCalls: 1,
          abortSignal: AbortSignal.timeout(30000)
        })
        nextBatch = Date.now() + 13_000
        requests++
        assert.equal(batch.warnings.length, 0, '模型返回参数警告')
        assert.equal(batch.embeddings.length, values.length, '返回条数不符')
        result.push(...batch.embeddings.map((v) => normalize(v, dimensions)))
        tokens += batch.usage.tokens
        console.log({ dimensions, taskType, requests, tokens, rows: result.length })
      }
      return result
    }
    const docs = await vectors(Object.values(passages), 'RETRIEVAL_DOCUMENT')
    const queries = await vectors(
      cases.map((q) => q.text),
      'RETRIEVAL_QUERY'
    )
    const rows = cases.map(({ name, expected }, i) => {
      const ranked = rank(docs, queries[i])
      return {
        name,
        rank: coverage(ranked, expected),
        best: +ranked[0].score.toFixed(4),
        top5: ranked
          .slice(0, 5)
          .map((item) => item.id)
          .join(',')
      }
    })
    console.table(rows)
    const positive = rows.filter((r) => r.rank !== null)
    console.log({
      dimensions,
      requests,
      tokens,
      estimatedUSD: Number.isFinite(tokens) ? tokens * price : null,
      singleTop1: positive.filter((r) => r.rank === 1).length,
      top3: positive.filter((r) => r.rank <= 3).length,
      top5: positive.filter((r) => r.rank <= 5).length,
      answerable: positive.length
    })
  }
}

if (process.argv.includes('--live')) {
  try {
    await compare()
  } catch (error) {
    // 不打印原始请求、密钥或响应正文。
    console.error(
      error.name,
      error.statusCode ?? error.cause?.code,
      error.code === 'ERR_ASSERTION' ? error.message : ''
    )
    process.exitCode = 1
  }
}
