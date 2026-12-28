'use server'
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
