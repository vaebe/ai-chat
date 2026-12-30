export const embeddingModel = 'google/gemini-embedding-001'
export const dimensions = 768
export const embeddingBatchSize = 16
export const indexProfile = embeddingModel + ':' + dimensions + ':text-v1:chunk-v1'

// 文档和问题共用分词，额外保留 K-043、api.search 和 v1.2.3 等完整标识符。
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
export function tokenize(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase()
  const words: string[] = normalized.match(/[a-z0-9_]+(?:[./-][a-z0-9_]+)+/g) ?? []
  for (const part of segmenter.segment(normalized)) {
    if (part.isWordLike) words.push(part.segment)
  }
  return words
}
