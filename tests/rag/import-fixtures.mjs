import './offline.mjs'
import assert from 'node:assert/strict'
import { randomUUID, hash } from 'node:crypto'

const { makePlan } = await import('@/app/ai/knowledge/import/split')
const { previewDocument } = await import('@/app/ai/knowledge/server/documents')
const { createImports } = await import('@/app/ai/knowledge/import/server/imports')
const { HttpError, missing } = await import('@/lib/http')

export const handbook = '# 研发手册\r\n## 联网工具\n每次可以读取 1～20 个公开网页，每页最多 8,000 字。'
export const update = handbook.replace('8,000', '9,000')
export const other = '# 依赖升级\n## 联网工具\n部分网页失败时，会返回其余页面正文和失败原因。每次搜索最多 6 条。'
export function textInput(text = handbook, options = {}) {
  return { text, baseId: 'manuals', name: '手册.md', requestId: randomUUID(), ...options }
}

export function fixture(options = {}) {
  const bases = new Map([
    ['A', ['manuals', 'projects']],
    ['B', ['private']]
  ])
  const docs = new Map(),
    versions = new Map(),
    aliases = new Map(),
    chunks = new Map()
  const objects = new Map(),
    calls = [],
    copies = [],
    reads = []
  const files = {
    async get(key) {
      reads.push(key)
      const bytes = objects.get('rag/' + key)
      if (!bytes) throw new Error('missing file')
      return bytes.slice()
    },
    async copy(from, to) {
      copies.push({ from, to })
      const bytes = objects.get('rag/' + from)
      if (!bytes || options.failCopy) throw new Error('offline copy error')
      objects.set('rag/' + to, bytes.slice())
    },
    async sign({ key, size, contentType: type, digest }) {
      return { url: 'https://offline.invalid/rag/' + key, headers: { size, type, digest }, method: 'PUT' }
    }
  }
  const pdfRows = new Map()
  let now = Date.now()
  const operations = new Map()
  const store = {
    async atomic(userId, fn) {
      // 所有读写都使用副本，避免在旧任务执行期间跟着其他事务改动。
      const tx = {
        pdf: {
          async state(id) {
            const row = pdfRows.get(id)
            if (row)
              return {
                jobId: row.jobId,
                pageCount: row.pageCount,
                submittedAt: row.submittedAt,
                staged: !!row.recognized
              }
          },
          async markSubmitted(id, pageCount) {
            assert.ok(!pdfRows.has(id))
            pdfRows.set(id, { pageCount, submittedAt: new Date(now), jobId: null })
          },
          async pending(id, jobId) {
            pdfRows.get(id).jobId = jobId
          },
          async stage(id, texts, credits) {
            Object.assign(pdfRows.get(id), { recognized: texts, credits, jobId: null })
          },
          async clearRecognition(id) {
            if (pdfRows.has(id)) Object.assign(pdfRows.get(id), { recognized: null, jobId: null })
          },
          async recognized(id) {
            const row = pdfRows.get(id)
            if (row?.recognized) return { recognized: row.recognized, credits: row.credits }
          },
          async save(id, pages, body) {
            pdfRows.set(id, { ...pdfRows.get(id), pageCount: pages.length, pages, body, jobId: null, recognized: null })
          },
          async text(id, page) {
            const row = pdfRows.get(id)
            if (page && !row.pages[page - 1]) throw new HttpError(409, '页码无效')
            return { text: page ? row.pages[page - 1].text : row.body, pages: row.pages.length }
          }
        },
        async lookup(requestId) {
          return aliases.get(userId + '/' + requestId)
        },
        async remember(requestId, entry) {
          aliases.set(userId + '/' + requestId, entry)
        },
        async document({ baseId, documentId, name }) {
          if (!bases.get(userId)?.includes(baseId)) missing()
          const id = documentId ?? randomUUID()
          if (!documentId)
            docs.set(id, { id, userId, baseId, name, nextVersion: 1, activeVersionId: null, pendingVersionId: null })
          const doc = docs.get(id)
          if (!doc || doc.userId !== userId || doc.baseId !== baseId || doc.deleted) missing()
          return structuredClone(doc)
        },
        async version(id) {
          const v = versions.get(id),
            doc = docs.get(v?.documentId)
          if (!v || v.userId !== userId || v.deleted || doc.deleted || !bases.get(userId)?.includes(doc.baseId))
            missing()
          const row = structuredClone(v)
          // PostgreSQL 的 jsonb 读回时可能改变对象的键序，页码数组仍按原序返回。
          if (row.pdfSelection) {
            const { pages, pageCount } = row.pdfSelection
            row.pdfSelection = { pages, pageCount }
          }
          return row
        },
        async discardPending(documentId, versionId) {
          const doc = docs.get(documentId)
          assert.equal(doc.pendingVersionId, versionId)
          versions.get(versionId).deleted = true
          doc.pendingVersionId = null
        },
        async insert(v, replaced) {
          const doc = docs.get(v.documentId)
          assert.equal(versions.has(v.id), false)
          if (replaced) versions.get(replaced).deleted = true
          doc.pendingVersionId = v.id
          doc.nextVersion++
          versions.set(v.id, structuredClone(v))
        },
        async save(v) {
          const doc = docs.get(v.documentId)
          assert.equal(doc.pendingVersionId, v.id)
          if (v.status === 'ready') {
            assert.equal(chunks.get(v.id).filter((c) => c.embedding).length, v.totalChunks)
            if (doc.activeVersionId) versions.get(doc.activeVersionId).status = 'superseded'
            doc.activeVersionId = v.id
            doc.pendingVersionId = null
          }
          versions.set(v.id, structuredClone(v))
        },
        async persistChunks(v, rows) {
          chunks.set(v.id, structuredClone(rows))
        },
        async batch(v, count) {
          return chunks
            .get(v.id)
            .slice(v.completedChunks, v.completedChunks + count)
            .map((c) => c.prefix + c.text)
        },
        async persistBatch(v, vectors) {
          options.beforeBatchWrite?.(v)
          vectors.forEach((vec, i) => {
            const c = chunks.get(v.id)[v.completedChunks + i]
            assert.equal(c.embedding, undefined)
            c.embedding = vec
          })
        },
        async running(at) {
          return [...versions.values()].filter(
            (v) => v.userId === userId && v.status === 'indexing' && v.leaseUntil > at
          ).length
        }
      }
      // 模拟正式仓库的账号级事务锁。文件读写和模型等待期间不持有锁。
      const operation = (operations.get(userId) ?? Promise.resolve()).then(() => fn(tx))
      operations.set(
        userId,
        operation.catch(() => {})
      )
      return operation
    }
  }
  const embed = async (userId, texts, id) => {
    const call = { userId, texts, id }
    calls.push(call)
    await options.embed?.(call, calls.length)
    return texts.map(() => [1, ...Array(767).fill(0)])
  }
  const api = createImports({
    store,
    files,
    embed,
    cloud: async () => options.cloud && { source: 'site', ...options.cloud },
    clock: () => now
  })
  return {
    api,
    preview: (userId, versionId, page) => previewDocument(userId, versionId, page, store, files),
    async stageText(userId, { text, ...target }) {
      const bytes = new TextEncoder().encode(text)
      const digest = hash('sha256', bytes)
      const plan = makePlan(target.name, text, digest)
      const ticket = await api.authorize(userId, { ...target, digest, size: bytes.length, preparation: 'worker' })
      if (!ticket.url) return ticket
      objects.set(new URL(ticket.url).pathname.slice(1), bytes)
      return api.complete(userId, ticket.versionId, plan)
    },
    embed,
    store,
    files,
    objects,
    calls,
    copies,
    reads,
    versions,
    pdfRows,
    docs,
    chunks,
    bases,
    tick(ms) {
      now += ms
    }
  }
}
