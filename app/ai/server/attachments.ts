import 'server-only'
import { hash } from 'node:crypto'
import { FilesError } from 'files-sdk'
import type { FileUIPart, UIMessage } from 'ai'
import type { z } from 'zod'
import { getChatAttachments, signUpload } from '@/lib/object-storage'
import { db } from '@/lib/prisma'
import { sql } from '@/lib/db'
import { checkRevision, readScope } from '../knowledge/server/scope.ts'
import { HttpError, missing } from '@/lib/http'
import { attachmentLimit, attachmentReference, uploadInput } from '@/app/ai/message-parts'

// 由账号、会话、消息和完整文件信息推导路径。不能用另一条消息的引用访问原件。
export function chatObjectKey(userId: string, id: string, turnId: string, part: FileUIPart) {
  if (attachmentReference(part.url)?.turnId !== turnId) return
  const digest = hash('sha256', JSON.stringify([userId, id, part.url, part.mediaType, part.filename]))
  return `messages/${turnId}/${digest}`
}

export async function authorizeAttachments(userId: string, body: unknown) {
  const input = uploadInput.parse(body)
  const conversation = await db.orm.public.AiConversation.where({ userId, id: input.id, deletedAt: null })
    .select('id')
    .first()
  if (!conversation) missing()
  const scope = await readScope(sql, userId, input.id)
  checkRevision(scope, input.scopeRevision)
  if (scope.knowledgeMode !== 'off') throw new HttpError(400, '选库后不支持附件')
  return signChatAttachments(userId, input)
}

export async function attachmentLocation(userId: string, url: string) {
  const ref = attachmentReference(url)
  if (!ref) return missing()
  const message = await db.orm.public.AiMessage.where({ id: ref.turnId, userId, role: 'user', deletedAt: null })
    .where((m) => m.conversation.some({ userId, deletedAt: null }))
    .select('conversationId', 'parts')
    .first()
  if (!message) return missing()
  const parts: UIMessage['parts'] = JSON.parse(message.parts)
  const part = parts.find((p) => p.type === 'file' && p.url === url)
  if (part?.type !== 'file') return missing()
  const key = chatObjectKey(userId, message.conversationId, ref.turnId, part)
  if (!key) return missing()
  return getChatAttachments().url(key, { expiresIn: 60 })
}

export async function signChatAttachments(userId: string, { id, turnId, files }: z.infer<typeof uploadInput>) {
  const issuedAt = Date.now()
  return Promise.all(
    files.map(async ({ size, digest, mediaType, filename }, index) => {
      const url = `/api/chat/attachments?message=${turnId}&file=${issuedAt}-${index}-${size}-${digest}`
      const part: FileUIPart = { type: 'file', mediaType, filename, url }
      const key = chatObjectKey(userId, id, turnId, part)
      if (!key) throw new HttpError(400, '附件信息无效')
      const ticket = await signUpload(getChatAttachments(), {
        key,
        size,
        contentType: mediaType,
        digest,
        expiresIn: 300
      })
      return { ...ticket, reference: url }
    })
  )
}

// 超过图片、文本上限时，再核对原件的容器头，避免改 MIME 后按更高限额提交。
function matchesLargeAttachment(bytes: Buffer, mediaType: string) {
  const header = bytes.toString('latin1', 0, 16)
  switch (mediaType) {
    case 'application/pdf':
      return header.startsWith('%PDF-')
    case 'audio/mpeg':
      return header.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
    case 'audio/wav':
      return /^(?:RIFF|RIFX|RF64|BW64)/.test(header) && header.startsWith('WAVE', 8)
    case 'audio/ogg':
      return header.startsWith('OggS')
    case 'audio/mp4':
    case 'video/mp4':
      // AVIF 也使用 ftyp 容器，不能误当 MP4。
      return header.startsWith('ftyp', 4) && !/^(?:avif|avis|mif1|msf1)$/.test(header.slice(8, 12))
    case 'video/webm':
      return bytes.readUInt32BE() === 0x1a45dfa3
    default:
      return false
  }
}

// 仅还原将交给模型的副本，数据库和浏览器历史始终使用站内引用。
export async function modelMessage(
  userId: string,
  id: string,
  message: UIMessage,
  history = false,
  onMissing?: () => void
): Promise<UIMessage> {
  if (message.role !== 'user' || !message.parts.some((part) => part.type === 'file')) return message
  const parts: UIMessage['parts'] = []
  for (const part of message.parts) {
    if (part.type !== 'file' || (history && part.url.startsWith('data:'))) {
      parts.push(part)
      continue
    }
    const ref = attachmentReference(part.url)
    const key = chatObjectKey(userId, id, message.id, part)
    if (!key || !ref) throw new HttpError(400, '请重新选择附件')
    // 上传签名只有 5 分钟。已传完的附件留出整批提交时间，避免与 24 小时孤儿清理竞争。
    const age = Date.now() - ref.issuedAt
    if (!history && (age < -60_000 || age > 3600_000)) throw new HttpError(400, '附件已过期，请重新上传')
    try {
      const file = await getChatAttachments().download(key, { timeout: 15000 })
      if (file.size !== undefined && file.size !== ref.size) throw new HttpError(400, '附件大小不一致，请重新上传')
      const bytes = Buffer.from(await file.arrayBuffer())
      if (bytes.length !== ref.size || hash('sha256', bytes) !== ref.digest)
        throw new HttpError(400, '附件内容不一致，请重新上传')
      if (!history && bytes.length > attachmentLimit('image/png') && !matchesLargeAttachment(bytes, part.mediaType))
        throw new HttpError(400, '附件内容与文件类型不符，请检查后重新上传')
      parts.push({ ...part, url: `data:${part.mediaType};base64,${bytes.toString('base64')}` })
    } catch (error) {
      if (
        history &&
        onMissing &&
        ((error instanceof FilesError && error.code === 'NotFound') ||
          (error instanceof Error && error.name === 'NoSuchKey'))
      ) {
        onMissing()
        parts.push({ type: 'text', text: '（历史附件已不存在，无法读取，请勿推测其内容）' })
        continue
      }
      if (error instanceof HttpError) throw error
      throw new HttpError(503, '读取附件失败，请稍后重试')
    }
  }
  return { ...message, parts }
}
