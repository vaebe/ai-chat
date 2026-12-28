import 'server-only'
import { HttpError } from '@/lib/http'
import { getKnowledgeDocuments, signUpload } from '@/lib/object-storage'
import type { FileStore } from './imports.ts'

export const documentStorage: FileStore = {
  async get(key, size) {
    const file = await getKnowledgeDocuments().download(key, { timeout: 90_000 })
    if (file.size !== undefined && file.size !== size) throw new HttpError(400, '文件大小校验失败')
    return new Uint8Array(await file.arrayBuffer())
  },
  async copy(from, to) {
    await getKnowledgeDocuments().copy(from, to, { timeout: 45_000 })
  },
  sign: (key, size, contentType, digest, expiresIn) =>
    signUpload(getKnowledgeDocuments().raw, 'rag', key, size, contentType, digest, expiresIn)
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
