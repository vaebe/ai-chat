import type { FileUIPart } from 'ai'
import { z } from 'zod'

export const maxAttachments = 20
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

// 历史附件最高为 10.5 MiB，预览、追问和清理仍要能读旧引用。新消息另按类型校验。
export function attachmentReference(url: string) {
  const match =
    /^\/api\/chat\/attachments\?message=([\w-]{1,128})&file=(\d{13})-([1-9]?\d)-([1-9]\d{0,7})-([a-f0-9]{64})$/.exec(
      url
    )
  if (!match || Number(match[3]) >= maxAttachments || Number(match[4]) > 10.5 * mb) return
  return { turnId: match[1], issuedAt: Number(match[2]), size: Number(match[4]), digest: match[5] }
}

const file = fileInfo.extend({ type: z.literal('file'), url: z.string().max(256).refine(attachmentReference) })
const text = z.object({ type: z.literal('text'), text: z.string().max(100000, '消息不能超过 10 万字') })
export const storedChatParts = z
  .array(z.discriminatedUnion('type', [text, file]))
  .min(1)
  .max(maxAttachments + 1, countError)
  .refine((parts) => parts.filter((p) => p.type === 'file').length <= maxAttachments, countError)
  .refine((parts) => parts.some((p) => p.type === 'file' || p.text.trim()), '请输入问题或添加附件')

export const chatParts = storedChatParts.refine(
  (parts) =>
    parts.every(
      (p) => p.type !== 'file' || (attachmentReference(p.url)?.size ?? Infinity) <= attachmentLimit(p.mediaType)
    ),
  '附件超出大小限制'
)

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
  if (draft.files.length > maxAttachments) return countError
  const message = text.shape.text.safeParse(draft.text)
  if (!message.success) return message.error.issues[0].message
  if (!draft.files.length && !draft.text.trim()) return '请输入问题或添加附件'
  for (const [i, part] of draft.files.entries()) {
    const result = draftFile.safeParse(part)
    if (!result.success) return `「${part.filename || '附件 ' + (i + 1)}」${result.error.issues[0].message}`
  }
}
