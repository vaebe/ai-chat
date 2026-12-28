import { DefaultChatTransport, type ChatTransport, type UIMessage } from 'ai'
import dayjs from 'dayjs'
import { getFileHash, uploadFile } from '@/lib/browser-upload'
import { draftFile, attachmentReference, maxAttachments } from '@/app/ai/message-parts'
import { useConversationStore } from '@/app/ai/store/conversation-store'
import { selectReasoningEffort, useInputStore } from '@/app/ai/store/input-store'

type Send = Parameters<ChatTransport<UIMessage>['sendMessages']>[0]
type Ticket = { expiresAt?: string; url: string; headers: Record<string, string>; reference: string }

async function uploadAttachments(message: UIMessage, options: Send, request: typeof fetch) {
  const { abortSignal: signal } = options
  const files = message.parts.filter((part) => part.type === 'file')
  if (files.length > maxAttachments) throw new Error(`每次最多添加 ${maxAttachments} 个附件`)
  const attachments: { file: File; info: { filename?: string; mediaType: string; size: number; digest: string } }[] = []
  for (const part of files) {
    signal?.throwIfAborted()
    const local = draftFile.safeParse(part)
    if (!local.success) throw new Error(local.error.issues[0].message)
    const { localFile: file, filename, mediaType } = local.data
    attachments.push({ file, info: { filename, mediaType, size: file.size, digest: await getFileHash(file) } })
  }
  async function authorize(start: number) {
    const response = await request('/api/chat/attachments', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: options.chatId,
        turnId: message.id,
        scopeRevision: (options.body as { scopeRevision?: number } | undefined)?.scopeRevision,
        files: attachments.slice(start).map(({ info }) => info)
      })
    })
    if (!response.ok) {
      const reason = response.status === 409 ? '会话范围已更新，请确认后重发' : '暂时无法上传附件，请稍后重试'
      throw Object.assign(new Error(reason), { statusCode: response.status })
    }
    const tickets: Ticket[] = await response.json()
    if (tickets.length !== attachments.length - start) throw new Error('附件授权失败，请重试')
    return tickets
  }
  const tickets = await authorize(0)
  for (const [index, { file }] of attachments.entries()) {
    signal?.throwIfAborted()
    // 逐个上传可能超过一批签名的有效期。保留成功的引用，只为剩余文件续签。
    const expiry = tickets[index].expiresAt
    if (expiry && Date.parse(expiry) <= Date.now() + 10000) {
      tickets.splice(index, tickets.length - index, ...(await authorize(index)))
    }
    const ticket = tickets[index]
    if (attachmentReference(ticket.reference)?.turnId !== message.id) throw new Error('附件授权失败，请重试')
    await uploadFile(ticket, file, request, signal)
  }
  signal?.throwIfAborted()
  let index = 0
  return message.parts.map((part) =>
    part.type === 'file'
      ? { type: part.type, mediaType: part.mediaType, filename: part.filename, url: tickets[index++].reference }
      : part
  )
}

// 历史和知识库由服务端恢复。只传本轮问题和已上传的附件引用。
export function createChatTransport(
  sendRequest = fetch,
  uploading?: (active: boolean) => void
): ChatTransport<UIMessage> {
  const { accountId } = useConversationStore.getState()
  // 计算摘要、续签或直传期间可能切换账号。旧会话不能沿用新登录态继续提交。
  const request: typeof fetch = (...args) => {
    if (useConversationStore.getState().accountId !== accountId) throw new Error('账号已切换')
    return sendRequest(...args)
  }
  const transport = new DefaultChatTransport<UIMessage>({
    api: '/api/chat',
    fetch: request,
    prepareSendMessagesRequest({ messages, id, body }) {
      const last = messages.at(-1)!
      const day = dayjs()
      return {
        body: {
          message: { id: last.id, role: last.role, parts: last.parts },
          id,
          timestamp: day.unix(),
          date: day.format('YYYY-MM-DD HH:mm:ss'),
          model: body?.model,
          reasoningEffort: body?.reasoningEffort,
          scopeRevision: body?.scopeRevision,
          publicQuery: body?.publicQuery,
          userTools: body?.userTools
        }
      }
    }
  })
  return {
    resumeStreamIsReplay: transport.resumeStreamIsReplay,
    reconnectToStream: (options) => transport.reconnectToStream(options),
    async sendMessages(options) {
      // 直接使用传输层的调用者也须在异步上传前确定本轮参数。
      if (!options.body || !('model' in options.body)) {
        const input = useInputStore.getState()
        options = {
          ...options,
          body: { ...options.body, model: input.selectedModel, reasoningEffort: selectReasoningEffort(input) }
        }
      }
      const last = options.messages.at(-1)
      if (last?.role !== 'user') throw new Error('请重新输入问题')
      if (!last.parts.some((p) => p.type === 'file')) return transport.sendMessages(options)
      uploading?.(true)
      try {
        const parts = await uploadAttachments(last, options, request)
        return transport.sendMessages({ ...options, messages: [{ ...last, parts }] })
      } finally {
        uploading?.(false)
      }
    }
  }
}
