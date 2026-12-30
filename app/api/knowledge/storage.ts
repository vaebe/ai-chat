import 'server-only'
import { hash } from 'node:crypto'
import { pluginFor } from '@/app/ai/knowledge/import/formats'
import type { Version } from '@/app/ai/knowledge/server/versions'
import { HttpError } from '@/lib/http'
import { getKnowledgeDocuments, signUpload, type UploadOptions } from '@/lib/object-storage'

export const temporaryKey = (versionId: string) => `staging/${versionId}`
export const documentPrefix = (documentId: string, versionId: string) => `documents/${documentId}/${versionId}/`

export function originalKey(documentId: string, versionId: string, leaseId: string | null = null) {
  return documentPrefix(documentId, versionId) + (leaseId ?? 'original')
}

export function planKey(v: { documentId: string; id: string }, digest: string) {
  return documentPrefix(v.documentId, v.id) + 'plan-' + digest
}

export const documentStorage = {
  async get(key: string, size: number) {
    const file = await getKnowledgeDocuments().download(key, { timeout: 90_000 })
    if (file.size !== undefined && file.size !== size) throw new HttpError(400, '文件大小校验失败')
    return new Uint8Array(await file.arrayBuffer())
  },
  async copy(from: string, to: string) {
    await getKnowledgeDocuments().copy(from, to, { timeout: 45_000 })
  },
  sign: (options: UploadOptions) => signUpload(getKnowledgeDocuments(), options)
}

export async function readOriginal(v: Version, key: string) {
  const bytes = await documentStorage.get(key, v.size)
  if (v.size !== bytes.length || v.digest !== hash('sha256', bytes))
    throw new HttpError(400, '文件大小或内容校验失败，请重新上传')
  const plugin = pluginFor(v.name)
  if (plugin.signature) {
    const signature = Buffer.from(bytes.subarray(0, 5)).toString('hex')
    if (signature.startsWith('d0cf11e0')) throw new HttpError(400, '不支持加密或旧版 Office 文档')
    if (!signature.startsWith(plugin.signature)) throw new HttpError(400, '文件内容与扩展名不符')
  }
  return bytes
}

export async function discardObject(key: string) {
  await getKnowledgeDocuments().delete(key, { timeout: 5000 })
}

// 仅处理一个版本下的候选副本，不能按文档目录批量删除已发布版本。
export async function discardUnusedCopies(prefix: string, keep: string) {
  if (!/^documents\/[\w-]+\/[\w-]+\/$/.test(prefix)) throw new Error('无效的版本路径')
  for await (const { key } of getKnowledgeDocuments().listAll({ prefix, timeout: 5000 })) {
    if (key !== keep && key.startsWith(prefix)) await discardObject(key)
  }
}
