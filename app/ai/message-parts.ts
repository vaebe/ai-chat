import { isToolUIPart, type FileUIPart, type UIMessage } from 'ai'
import { z } from 'zod'

// 同一步可能有多个文本块。只有最后一次工具调用或新步骤之后的文字属于回答正文。
export function answerStart(parts: UIMessage['parts']) {
  return parts.findLastIndex((part) => part.type === 'step-start' || isToolUIPart(part)) + 1
}

export function answerText(parts: UIMessage['parts']) {
  return parts
    .slice(answerStart(parts))
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('')
}

export const maxAttachments = 20
export const maxMessageLength = 100000
const mb = 1024 * 1024
const categories = [
  {
    label: '图片、文本',
    limit: 1,
    types: [
      'image/png',
      'image/jpeg',
      'image/gif',
      'image/webp',
      'image/avif',
      'text/plain',
      'text/csv',
      'text/markdown',
      'application/json'
    ]
  },
  { label: 'PDF', limit: 5, types: ['application/pdf'] },
  {
    label: '音视频',
    limit: 10,
    types: ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/ogg', 'video/mp4', 'video/webm']
  }
]
export const attachmentAccept = categories.flatMap((group) => group.types).join(',')
export const attachmentHint =
  `每条最多 ${maxAttachments} 个附件\n` + categories.map(({ label, limit }) => `${label} ${limit} MB`).join(' · ')

export function attachmentLimit(mediaType: string) {
  return (categories.find((group) => group.types.includes(mediaType))?.limit ?? 0) * mb
}

const unsupported = '聊天不支持此文件类型'
export function attachmentError(mediaType: string, size: number) {
  const limit = attachmentLimit(mediaType)
  if (!limit) return unsupported
  if (!Number.isSafeInteger(size) || size <= 0) return '附件为空或无法读取，请重新选择'
  if (size > limit) return `附件不能超过 ${limit / mb} MB`
}

const fileInfo = z.object({
  mediaType: z.string().refine((type) => attachmentLimit(type) > 0, unsupported),
  filename: z.string().max(255, '文件名不能超过 255 字').optional()
})
const countError = `每次最多添加 ${maxAttachments} 个附件`
export const uploadInput = z.object({
  id: z.string().trim().min(1).max(128),
  turnId: z.string().regex(/^[\w-]{1,128}$/),
  scopeRevision: z.number().int().nonnegative().optional(),
  files: z
    .array(
      fileInfo
        .extend({
          size: z.number().int().positive(),
          digest: z.string().regex(/^[a-f0-9]{64}$/)
        })
        .refine(({ size, mediaType }) => size <= attachmentLimit(mediaType), '附件超出大小限制')
    )
    .min(1)
    .max(maxAttachments, countError)
})
export type AttachmentUpload = z.infer<typeof uploadInput>

const maxAttachmentBytes = Math.max(...categories.map(({ limit }) => limit)) * mb

export function attachmentReference(url: string) {
  const match =
    /^\/api\/chat\/attachments\?message=([\w-]{1,128})&file=(\d{13})-([1-9]?\d)-([1-9]\d{0,7})-([a-f0-9]{64})$/.exec(
      url
    )
  if (!match || Number(match[3]) >= maxAttachments || Number(match[4]) > maxAttachmentBytes) return
  return { turnId: match[1], issuedAt: Number(match[2]), size: Number(match[4]), digest: match[5] }
}

function messageError(text: string, fileCount: number) {
  if (fileCount > maxAttachments) return countError
  if (text.length > maxMessageLength) return '消息不能超过 10 万字'
  if (!fileCount && !text.trim()) return '请输入问题或添加附件'
}

const file = fileInfo
  .extend({ type: z.literal('file'), url: z.string().max(256) })
  .refine(
    ({ url, mediaType }) => (attachmentReference(url)?.size ?? Infinity) <= attachmentLimit(mediaType),
    '附件引用无效或超出大小限制'
  )
const text = z.object({ type: z.literal('text'), text: z.string() })
export const chatParts = z
  .array(z.discriminatedUnion('type', [text, file]))
  .min(1)
  .max(maxAttachments + 1, countError)
  .superRefine((parts, ctx) => {
    const texts = parts.filter((part) => part.type === 'text')
    const message = messageError(texts.map((part) => part.text).join(''), parts.length - texts.length)
    if (message) ctx.addIssue({ code: 'custom', message })
  })

// 本地草稿在首页跳转、失败重试时仍可预览。发送前会换成站内引用。
export const draftFile = fileInfo
  .extend({
    type: z.literal('file'),
    localFile: z.instanceof(File, { message: '附件无法读取，请重新选择' })
  })
  .refine((part) => part.localFile.type === part.mediaType, '附件类型不一致，请重新选择')
  .superRefine(({ mediaType, localFile }, ctx) => {
    const message = attachmentError(mediaType, localFile.size)
    if (message) ctx.addIssue({ code: 'custom', message })
  })

export function draftError(draft: { files: (FileUIPart & { localFile: File })[]; text: string }) {
  const message = messageError(draft.text, draft.files.length)
  if (message) return message
  for (const [i, part] of draft.files.entries()) {
    const result = draftFile.safeParse(part)
    if (!result.success) return `「${part.filename || '附件 ' + (i + 1)}」${result.error.issues[0].message}`
  }
}
