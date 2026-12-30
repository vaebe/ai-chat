export type KnowledgeScope = {
  baseId: string | null
  baseName: string | null
  scopeRevision: number
  needsReselection: boolean
}

export function emptyScope(): KnowledgeScope {
  return { baseId: null, baseName: null, scopeRevision: 0, needsReselection: false }
}

export type KnowledgeCitation = {
  ref: string
  order: number
  documentId: string
  versionId: string
  chunkId: string
  name: string
  headingPath: string
  page?: number
  paragraph?: number
}

export type RetrievalReason = 'no_match' | 'context_budget'

export type RetrievalItem = Omit<KnowledgeCitation, 'order' | 'ref'> & {
  score: number
  keywordScore: number
  selected: boolean
  reason: string
  ref?: string
}

export type RetrievalReport = {
  items: RetrievalItem[]
  elapsedMs: number
  estimatedTokens: number
}
export type RetrievalPreview = Omit<RetrievalReport, 'items'> & {
  items: (RetrievalItem & { text: string; relevance: number; ordinal?: number })[]
  allChunksSelected?: boolean
}
export type UsageDetails = {
  system: number
  tools: number
  question: number
  history: number
  documents: number
  summary: number
  web?: number
  inputTokens?: number
  outputTokens?: number
}

export type KnowledgeBase = {
  id: string
  name: string
  description: string
  documentCount: number
  readyCount: number
  conversationCount: number
  updatedAt: string
}

export type KnowledgeDocument = {
  id: string
  baseId: string
  name: string
  updatedAt: string
  active: VersionProgress | null
  pending: VersionProgress | null
}

export type DocumentPreview = { name: string; text: string; pages?: number; startOffset?: number }

export type ListedChunk = Pick<KnowledgeCitation, 'headingPath' | 'page' | 'paragraph'> & {
  id: string
  ordinal: number
  text: string
  startOffset: number
  overlap: number
}

export type ChunkPage = {
  name: string
  totalChunks: number
  page: number
  pages: number
  items: ListedChunk[]
}

export type PageCounts = { total: number; cloud: number }

export type VersionProgress = {
  id: string
  version: number
  status: 'uploading' | 'pending' | 'paused' | 'indexing' | 'ready' | 'failed' | 'superseded'
  completedChunks: number
  totalChunks: number
  canReplace: boolean
  resume?: { name: string; pages?: PageCounts }
  retryCloud?: { name: string; mode: 'auto' | 'cloud'; source: 'site' | 'personal' }
  error: string | null
}

export type ImportResult = {
  documentId: string
  versionId: string
  status: VersionProgress['status']
  unchanged: boolean
  totalChunks: number
  completedChunks: number
}

export type UploadTicket = ImportResult & {
  reuseUpload?: boolean
  maxBytes?: number
  url?: string
  headers?: Record<string, string>
  method?: 'PUT'
  expiresAt?: string
}
