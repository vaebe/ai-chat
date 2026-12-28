'use server'

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { HttpError, type ApiResponse } from '@/lib/http'
import type { RetrievalPreview } from './types'
import { id as baseIdSchema } from '@/app/ai/knowledge/server/versions'
import {
  baseDetails,
  listChunks,
  listBases,
  removeResource,
  saveBase,
  type BaseConfirmation,
  type DocumentConfirmation,
  type BaseInput
} from '@/app/ai/knowledge/server/bases'
import { previewDocument } from '@/app/ai/knowledge/server/documents'
import { authorized } from '@/app/ai/knowledge/server/response'

export async function listKnowledgeBases() {
  return authorized((userId) => listBases(userId))
}
export async function createKnowledgeBase(input: BaseInput) {
  return authorized((userId) => saveBase(userId, input, true))
}
export async function updateKnowledgeBase(input: BaseInput & { id: string }) {
  return authorized((userId) => saveBase(userId, input, false))
}
export async function getKnowledgeBase(id: string) {
  return authorized(async (userId) => {
    const details = await baseDetails(userId, id)
    const { cloudPdf } = await import('@/app/ai/knowledge/import/server/cloud')
    const cloud = cloudPdf()
    return { ...details, pdfCloud: cloud ? { id: cloud.id, label: cloud.label } : null }
  })
}
export async function deleteKnowledgeBase(expected: BaseConfirmation) {
  return authorized((userId) => removeResource(userId, { kind: 'base', expected }))
}
export async function deleteKnowledgeDocument(expected: DocumentConfirmation) {
  return authorized((userId) => removeResource(userId, { kind: 'document', expected }))
}
export async function previewKnowledgeDocument(versionId: string, page = 1) {
  return authorized((userId) => previewDocument(userId, versionId, page))
}

export async function listKnowledgeChunks(baseId: string, versionId: string, target: string | number = 1) {
  return authorized((userId) => listChunks(userId, baseId, versionId, target))
}

const retrievalInput = z.strictObject({
  baseIds: z
    .array(baseIdSchema)
    .min(1)
    .max(3)
    .refine((ids) => new Set(ids).size === ids.length),
  query: z
    .string()
    .trim()
    .min(1)
    .max(1800)
    .refine((value) => !value.includes('\0'))
})

export async function testRetrieval(input: z.input<typeof retrievalInput>): Promise<ApiResponse<RetrievalPreview>> {
  const { code, msg, data } = await authorized(async (userId) => {
    const parsed = retrievalInput.safeParse(input)
    if (!parsed.success) throw new HttpError(400, '请检查知识库范围和问题长度')
    const { previewRetrieval } = await import('@/app/ai/knowledge/search/query')
    return previewRetrieval({ ...parsed.data, userId, requestId: randomUUID() })
  }, '资料检索失败，请稍后重试')
  if (!data) return { code, msg }
  return { code, msg: data.notice ?? '检索完成', data: data.report }
}
