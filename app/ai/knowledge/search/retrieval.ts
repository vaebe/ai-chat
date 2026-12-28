import { tokenize } from './profile.ts'
import type { KnowledgeCitation, RetrievalItem, RetrievalPreview, RetrievalReport } from '../types.ts'

export type Evidence = Omit<KnowledgeCitation, 'order'> & { text: string }
export type Passage = Omit<Evidence, 'ref'> & { score: number; tableHeader?: string | null }
export type SourceHit = Passage & {
  ordinal?: number
  keywordScore: number
  vector: number[]
  vectorRank?: number
  keywordRank?: number
}
type SearchStatus = 'empty' | 'indexing' | 'failed' | 'ready'
type Document = { id: string; name: string; versionId: string; totalChunks: number }
type Previous = { text: string; titles: string[] }
export type QueryGuard = {
  check: () => Promise<void>
  signal?: AbortSignal
}
export type SearchInput = {
  guard?: QueryGuard
  userId: string
  baseIds: string[]
  query: string
  requestId: string
  budget?: number
  previous?: Previous
}
export type SearchServices = {
  corpus: (userId: string, baseIds: string[]) => Promise<{ status: SearchStatus; documents: Document[] }>
  embed: (userId: string, query: string, requestId: string, guard?: QueryGuard) => Promise<number[]>
  candidates: (input: {
    userId: string
    baseIds: string[]
    vector: number[]
    terms: string[]
    documentId?: string
  }) => Promise<SourceHit[]>
}
export type SearchResult = {
  status: SearchStatus
  selected: Evidence[]
  report: RetrievalReport
  preview: RetrievalPreview['items']
  allChunksSelected?: boolean
  notice?: string
  clarification?: string
}

export function emptySearch(status: SearchStatus, clarification?: string): SearchResult {
  return { status, selected: [], report: { items: [], elapsedMs: 0, estimatedTokens: 0 }, preview: [], clarification }
}

export function estimateTokens(text: string) {
  const latin = text.match(/[\x00-\x7f]/g)?.length ?? 0
  return Math.ceil(latin / 3) + text.length - latin
}

export function passageText({ text, tableHeader }: Pick<Passage, 'text' | 'tableHeader'>) {
  return tableHeader ? tableHeader + '\n' + text : text
}

const followUp = /^(?:那|它|此时|这个|这些|该文档|上面|上述|前者|后者|两者|如果失败|还有呢)/
const ambiguous =
  /^(?:它|这个|该文档|那(?:么)?[，,\s]*(?:失败|怎么办|怎么做|然后|还有|其他|剩下|这个|那个|呢)|如果失败|上面|上述|前者|后者|两者|还有呢)/

// 上一轮只提供同范围的用户问题和已核验标题。旧回复不作为新证据。
export function expandQuestion(question: string, previous?: Previous) {
  const current = question.trim()
  if (!previous || !followUp.test(current)) return current
  const context = [previous.text.slice(0, 300), ...previous.titles.slice(0, 3)].join('\n')
  return [context.slice(0, Math.max(0, 1799 - current.length)), current].join('\n').trim()
}

function source(hit: SourceHit): Omit<KnowledgeCitation, 'order' | 'ref'> {
  const { documentId, versionId, chunkId, name, headingPath, page, paragraph } = hit
  return { documentId, versionId, chunkId, name, headingPath, page, paragraph }
}

function inTop20(rank?: number) {
  return rank !== undefined && rank > 0 && rank <= 20
}

function mergeHits(hits: SourceHit[]) {
  const merged = new Map<string, { hit: SourceHit; semantic: number; keyword: number }>()
  let maxSemantic = 0
  let maxKeyword = 0
  for (const hit of hits) {
    const vectorHit = inTop20(hit.vectorRank)
    const keywordHit = inTop20(hit.keywordRank)
    if (!vectorHit && !keywordHit) continue
    // SQL 会返回两路原始分数，只有进入对应召回列表的片段才能参与该路归一化。
    const semantic = vectorHit && Number.isFinite(hit.score) ? Math.max(0, hit.score) : 0
    const keyword = keywordHit && Number.isFinite(hit.keywordScore) ? Math.max(0, hit.keywordScore) : 0
    maxSemantic = Math.max(maxSemantic, semantic)
    maxKeyword = Math.max(maxKeyword, keyword)
    const old = merged.get(hit.chunkId)
    if (!old) {
      merged.set(hit.chunkId, { hit: { ...hit, text: passageText(hit) }, semantic, keyword })
      continue
    }
    old.semantic = Math.max(old.semantic, semantic)
    old.keyword = Math.max(old.keyword, keyword)
    old.hit.score = Math.max(old.hit.score, hit.score)
    old.hit.keywordScore = Math.max(old.hit.keywordScore, hit.keywordScore)
  }
  return [...merged.values()]
    .map(({ hit, semantic, keyword }) => ({
      hit,
      keyword,
      relevance: 0.7 * (maxSemantic ? semantic / maxSemantic : 0) + 0.3 * (maxKeyword ? keyword / maxKeyword : 0),
      cost: estimateTokens(JSON.stringify({ ...source(hit), text: hit.text })) + 30
    }))
    .sort(
      (a, b) => b.relevance - a.relevance || b.hit.score - a.hit.score || a.hit.chunkId.localeCompare(b.hit.chunkId)
    )
}

export function rankPassages(hits: SourceHit[], options: { budget?: number; targetIds?: string[] } = {}) {
  const candidates = mergeHits(hits)
  const remaining = new Set(options.targetIds)
  const reasons = new Map<string, string>()
  const chosen: SourceHit[] = []
  const budget = Math.min(6000, options.budget ?? 6000)
  let estimatedTokens = 0
  while (chosen.length < 5) {
    let best: (typeof candidates)[number] | undefined
    let highest = -Infinity
    for (const candidate of candidates) {
      const { hit, relevance, cost } = candidate
      if (reasons.has(hit.chunkId)) continue
      if (!hit.text.trim() || !Number.isFinite(hit.score) || (hit.score < 0.55 && !candidate.keyword)) {
        reasons.set(hit.chunkId, '相关度较低')
        continue
      }
      if (cost + estimatedTokens > budget) {
        reasons.set(hit.chunkId, '超出上下文预算')
        continue
      }
      // 比较时每份资料都需要可核对的原文，两边写法一致也保留各自的出处。
      const needed = remaining.has(hit.documentId)
      let overlap = 0
      for (const prior of chosen) {
        // 向量写入前已归一化，点积即余弦相似度。
        const similarity = hit.vector.reduce((sum, n, i) => sum + n * prior.vector[i], 0)
        if (
          !needed &&
          (prior.text.trim() === hit.text.trim() || (prior.documentId === hit.documentId && similarity > 0.985))
        ) {
          reasons.set(hit.chunkId, '与已选片段重复')
          break
        }
        overlap = Math.max(overlap, similarity)
      }
      if (reasons.has(hit.chunkId)) continue
      const value = 0.75 * relevance - 0.25 * overlap + (needed ? 2 : 0)
      if (value > highest) {
        highest = value
        best = candidate
      }
    }
    if (!best) break
    estimatedTokens += best.cost
    chosen.push(best.hit)
    remaining.delete(best.hit.documentId)
    reasons.set(best.hit.chunkId, '已选入上下文')
  }
  const selected: Evidence[] = chosen.map((hit, index) => ({ ...source(hit), text: hit.text, ref: 'K' + (index + 1) }))
  const items: RetrievalItem[] = candidates.map(({ hit }) => {
    const ref = selected.find((item) => item.chunkId === hit.chunkId)?.ref
    return {
      ...source(hit),
      score: hit.score,
      keywordScore: hit.keywordScore,
      selected: Boolean(ref),
      ref,
      reason: reasons.get(hit.chunkId) ?? '已达片段数量上限'
    }
  })
  const preview = items.map((item, index) => {
    const { hit, relevance } = candidates[index]
    return { ...item, text: hit.text, ordinal: hit.ordinal, relevance }
  })
  return { selected, items, preview, estimatedTokens, missingTargets: [...remaining] }
}

// 仅有向量候选时仍按第一阶段的规则取前 20 条，再共用筛选、去重和编号。
export function selectEvidence(candidates: Passage[], budget = 6000) {
  const hits = [...candidates]
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
    .map((hit, i) => ({ ...hit, vectorRank: i + 1, keywordScore: 0, vector: [] }))
  return rankPassages(hits, { budget }).selected
}

const comparison = /对比|比较|区别|差异|不同|异同|分别|各自|\bvs\b/i
const normalize = (name: string) => name.normalize('NFKC').toLowerCase()
const stem = (name: string) => normalize(name).replace(/\.(?:md|txt|docx|pdf)$/, '')

function documentLabels(documents: Document[]) {
  const labels = new Set(documents.flatMap((d) => [normalize(d.name), stem(d.name)]))
  return [...labels].filter(Boolean).sort((a, b) => b.length - a.length)
}

function comparisonTargets(query: string, documents: Document[], previous?: Previous) {
  if (!comparison.test(query)) return
  const text = normalize(query)
  // 书名号明确指定资料。普通引号也常用于标注概念，仅在匹配库内文件名时限定检索范围。
  const labels = documentLabels(documents)
  let names: string[] = []
  let unmatched = text.replace(/《([^》]+)》|“([^”]+)”/g, (_, book, quoted) => {
    if (book || labels.includes(quoted) || stem(quoted) !== quoted) names.push(book ?? quoted)
    return ' '
  })
  if (names.length < 2) {
    // 先匹配完整文件名，避免把“新版手册.pdf”再算成另一份“手册”。
    for (const label of labels) {
      if (!unmatched.includes(label)) continue
      const suffix = unmatched.slice(unmatched.indexOf(label) + label.length).match(/^\.(?:md|txt|docx|pdf)\b/)?.[0]
      const name = stem(label) === label && suffix ? label + suffix : label
      names.push(name)
      unmatched = unmatched.replaceAll(name, ' ')
    }
  }
  if (!names.length && followUp.test(query)) names = [...new Set(previous?.titles)]
  if (!names.length && !/两份|两篇|两个文档/.test(query)) return
  const targets: Document[] = []
  for (const name of names) {
    const exact = documents.filter((d) => normalize(d.name) === normalize(name))
    const matches =
      exact.length || normalize(name) !== stem(name) ? exact : documents.filter((d) => stem(d.name) === stem(name))
    if (matches.length > 1) return { clarification: '所选范围内有同名资料，请缩小知识库范围或指定完整文件名。' }
    if (matches.length && !targets.some((d) => d.id === matches[0].id)) targets.push(matches[0])
  }
  if (names.length > 2 || !names.length) return { clarification: '请明确要比较的两份文档名称。' }
  return { targets }
}

const stopWords = new Set(
  '的 和 与 在 了 是 吗 呢 怎么 办 如何 这个 这些 它 能 可以 什么 有 那 一 几 请问 几个 多少 多少个 一次 条 几条 分别 对比 比较 区别 不同 各自 差异'.split(
    ' '
  )
)

function keywords(query: string, previous?: Previous, targets?: Document[]) {
  // 向量保留前文，关键词优先用本轮实词。历史文件后缀、次数量词和比较对象的标题不能单独作为依据。
  let text = normalize(query)
  if (previous && ambiguous.test(query))
    text = [previous.text.slice(0, 300), ...previous.titles.map(stem), text].join(' ')
  if (targets) {
    text = text.replace(/《[^》]+》/g, ' ')
    for (const label of documentLabels(targets)) text = text.replaceAll(label, ' ')
  }
  const terms = new Set(tokenize(text))
  for (const term of terms) {
    if (stopWords.has(term)) terms.delete(term)
    if (/[./-]/.test(term)) for (const part of term.split(/[./-]/)) terms.delete(part)
  }
  return [...terms].slice(-48)
}

export async function retrieve(input: SearchInput, services: SearchServices): Promise<SearchResult> {
  const start = Date.now()
  const { userId, baseIds, requestId, previous } = input
  const { status, documents } = await services.corpus(userId, baseIds)
  const query = input.query.trim()
  const empty = (clarification?: string) => {
    const result = emptySearch(status, clarification)
    result.report.elapsedMs = Date.now() - start
    return result
  }
  if (status !== 'ready') return empty()
  if (
    ambiguous.test(query) &&
    (!previous?.text.trim() || (/^(它(?!们)|这个|该文档)/.test(query) && new Set(previous.titles).size > 1))
  ) {
    return empty('请说明指的是哪份资料或哪个问题。')
  }
  const compare = comparisonTargets(query, documents, previous)
  if (compare?.clarification) return empty(compare.clarification)
  const targets = compare?.targets
  if (targets && !targets.length) return empty('在所选范围内未找到要比较的文档，请核对名称。')
  const question = expandQuestion(query, previous)
  const vector = await services.embed(userId, question, requestId, input.guard)
  const terms = keywords(query, previous, targets)
  const opts = { userId, baseIds, vector, terms }
  // 指定两份资料时分开查找，避免高分片段挤掉另一侧。两路补查共用同一个问题向量。
  const hits = targets
    ? (await Promise.all(targets.map((d) => services.candidates({ ...opts, documentId: d.id })))).flat()
    : await services.candidates(opts)
  const ranked = rankPassages(hits, { targetIds: targets?.map((d) => d.id), budget: input.budget })
  const report = { items: ranked.items, estimatedTokens: ranked.estimatedTokens, elapsedMs: Date.now() - start }
  const preview = ranked.preview
  const missing = targets && (targets.length < 2 || ranked.missingTargets.length > 0)
  // 候选只取前几名，全部入选也不代表覆盖全文。按本轮检索范围内的生效版本核对段数。
  const allChunksSelected = (targets ?? documents).every(
    (doc) => ranked.selected.filter((item) => item.versionId === doc.versionId).length === doc.totalChunks
  )
  return {
    status,
    report,
    preview,
    selected: ranked.selected,
    allChunksSelected,
    notice: missing ? '部分比较资料没有找到依据，只能回答有原文支持的部分。' : undefined
  }
}
