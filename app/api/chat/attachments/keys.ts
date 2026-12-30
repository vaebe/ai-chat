import 'server-only'
import { hash } from 'node:crypto'
import type { FileUIPart } from 'ai'
import type { AiMessage } from '@/app/ai/conversation'
import { attachmentReference, chatParts } from '@/app/ai/message-parts'

// 签发、读取和清理都按账号、会话、消息和完整文件信息推导同一路径。
export function chatObjectKey(userId: string, id: string, turnId: string, part: FileUIPart) {
  if (attachmentReference(part.url)?.turnId !== turnId) return
  const digest = hash('sha256', JSON.stringify([userId, id, part.url, part.mediaType, part.filename]))
  return `messages/${turnId}/${digest}`
}

// 新消息仅接受近一小时签发的引用，再给上传中断或消息提交留足余量。
export function expiredChatAttachments(items: { key: string; lastModified?: number }[], now: number) {
  const cutoff = now - 86_400_000
  const candidates = new Map<string, Set<string>>()
  for (const { key, lastModified } of items) {
    if (!lastModified || !Number.isSafeInteger(lastModified) || lastModified <= 0 || lastModified >= cutoff) continue
    const turnId = /^messages\/([\w-]{1,128})\/[a-f0-9]{64}$/.exec(key)?.[1]
    if (!turnId) continue
    const keys = candidates.get(turnId) ?? new Set<string>()
    keys.add(key)
    candidates.set(turnId, keys)
  }
  return candidates
}

type AttachmentMessage = Pick<AiMessage, 'id' | 'userId' | 'conversationId' | 'parts'> & {
  conversation: { userId: string } | null
}

export function orphanedChatAttachments(candidates: Map<string, Set<string>>, records: AttachmentMessage[]) {
  const remaining = new Map(candidates)
  let skipped = 0
  for (const { id, userId, conversationId, conversation, parts } of records) {
    // 同一轮可能有多次上传，只保留实际落库的引用。记录异常时整轮留待复查。
    try {
      if (conversation?.userId !== userId) throw new Error('消息归属异常')
      const keys = new Set(candidates.get(id))
      for (const part of chatParts.parse(JSON.parse(parts))) {
        if (part.type !== 'file') continue
        const key = chatObjectKey(userId, conversationId, id, part)
        if (!key) throw new Error('附件引用异常')
        keys.delete(key)
      }
      remaining.set(id, keys)
    } catch {
      remaining.delete(id)
      skipped++
    }
  }
  return { keys: [...remaining.values()].flatMap((set) => [...set]), skipped }
}
