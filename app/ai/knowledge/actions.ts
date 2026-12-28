'use server'

import { auth } from '@clerk/nextjs/server'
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
  const { userId } = await auth()
  if (!userId) return { code: 401, msg: '请先登录' }
  const parsed = retrievalInput.safeParse(input)
  if (!parsed.success) return { code: 400, msg: '请检查知识库范围和问题长度' }
  try {
    const { previewRetrieval } = await import('@/app/ai/knowledge/search/query')
    const { report, notice } = await previewRetrieval({ ...parsed.data, userId, requestId: randomUUID() })
    return { code: 0, msg: notice ?? '检索完成', data: report }
  } catch (error) {
    return error instanceof HttpError
      ? { code: error.status, msg: error.message }
      : { code: 503, msg: '资料检索失败，请稍后重试' }
  }
}
