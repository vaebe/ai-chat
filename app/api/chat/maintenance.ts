import 'server-only'
import { FilesError } from 'files-sdk'
import { sql } from '@/lib/db'
import { db } from '@/lib/prisma'
import { getChatAttachments } from '@/lib/object-storage'
import { expiredChatAttachments, orphanedChatAttachments } from './attachments/keys.ts'

// 进度存在私有桶，跨 Vercel 实例接着扫。浏览器签名只允许写入 messages/ 下的指定对象。
const cursorKey = 'maintenance/chat-attachments.cursor'
const timeout = 5000

async function liveMessages(ids: string[]) {
  return db.orm.public.AiMessage.where({ role: 'user', deletedAt: null })
    .where((row) => row.id.in(ids))
    .where((row) => row.conversation.some({ deletedAt: null }))
    .select('id', 'userId', 'conversationId', 'parts')
    .include('conversation', (conversation) => conversation.select('userId'))
    .all()
}

async function cleanChatAttachments() {
  const files = getChatAttachments()
  let cursor: string | undefined
  try {
    cursor = await (await files.download(cursorKey, { timeout })).text()
  } catch (error) {
    if (!(error instanceof FilesError && error.code === 'NotFound')) throw error
  }

  const options = { prefix: 'messages/', limit: 32, timeout }
  // 存储端可能让旧的分页令牌失效。从头再读一页，避免后续所有任务都卡在同一页。
  const page = await files.list({ ...options, cursor }).catch((error) => {
    if (!cursor) throw error
    return files.list(options)
  })
  const candidates = expiredChatAttachments(page.items, Date.now())
  const records = candidates.size ? await liveMessages([...candidates.keys()]) : []
  const { keys, skipped } = orphanedChatAttachments(candidates, records)
  const results = await Promise.allSettled(keys.map((key) => files.delete(key, { timeout })))
  const failed = results.filter((r) => r.status === 'rejected').length
  // 删除失败的对象留到下一轮全量扫描，避免某个对象阻塞后续页面。
  if (page.cursor) await files.upload(cursorKey, page.cursor, { timeout })
  else if (cursor) await files.delete(cursorKey, { timeout })
  return { scanned: page.items.length, removed: keys.length - failed, failed, skipped }
}

async function cleanExpiredCancellations() {
  await sql(`DELETE FROM pending_turn_cancel WHERE "createdAt" < now() - interval '24 hours'`)
}

export async function runChatMaintenance() {
  const [attachments, cancellations] = await Promise.allSettled([cleanChatAttachments(), cleanExpiredCancellations()])
  if (attachments.status === 'rejected') throw attachments.reason
  if (cancellations.status === 'rejected') throw cancellations.reason
  return attachments.value
}
