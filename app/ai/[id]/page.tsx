'use client'

import { useParams } from 'next/navigation'
import Link from 'next/link'
import { useConversationStore } from '@/app/ai/store/conversation-store'
import { useUIStore } from '@/app/ai/store/ui-store'
import { useMessageOperations } from '@/app/ai/hooks/use-message-operations'
import { useEffect, useRef, useState } from 'react'
import { useChat } from '@ai-sdk/react'
import { ChatProvider, useChatContext } from '@/app/ai/context/chat-context'
import { MessageList } from './components/message-list'
import { ChatMessageInput } from './components/chat-message-input'
import { toast } from 'sonner'

function ChatContent({ conversationId }: { conversationId: string }) {
  const takeFirstMessage = useConversationStore((state) => state.takeFirstMessage)
  const { fetchMessages, processMessages, generateConversationTitle } = useMessageOperations()

  const { chat } = useChatContext()
  const { messages, status, setMessages, sendMessage } = useChat({ chat })

  const messagesLoading = useUIStore((state) => state.messagesLoading)
  const [unavailable, setUnavailable] = useState(false)
  const initializedId = useRef<string | null>(null)

  useEffect(() => {
    if (initializedId.current === conversationId) return
    initializedId.current = conversationId

    const firstMessage = takeFirstMessage(conversationId)
    if (firstMessage) {
      // 标题跟随这次发送的会话，切换页面后也不会改到其他会话。
      sendMessage(firstMessage).then(() => {
        if (chat.status === 'ready' && chat.lastMessage?.role === 'assistant') {
          generateConversationTitle(conversationId)
        }
      })
      return
    }

    const loadHistory = async () => {
      const res = await fetchMessages(conversationId)
      if (res.code === 404) {
        setUnavailable(true)
        return
      }
      if (res.code !== 0) {
        toast('获取对话详情失败!')
        return
      }

      setMessages(processMessages(res.data ?? []))
    }

    loadHistory().catch(() => toast('获取对话详情失败!'))
  }, [
    conversationId,
    takeFirstMessage,
    chat,
    sendMessage,
    generateConversationTitle,
    fetchMessages,
    processMessages,
    setMessages
  ])

  if (unavailable) {
    return (
      <div className="flex flex-1 animate-rise flex-col items-center justify-center gap-4">
        <p className="font-serif text-xl font-medium">对话不存在或已删除</p>
        <Link className="text-sm text-gold underline-offset-4 hover:underline" href="/ai" replace>
          开启新对话
        </Link>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MessageList messages={messages} status={status} loading={messagesLoading} />
      <ChatMessageInput className="mx-auto mt-2 mb-6 w-[88%] max-w-[46rem] shrink-0" />
    </div>
  )
}

export default function Page() {
  const conversationId = useParams<{ id: string }>().id

  return (
    <ChatProvider key={conversationId} conversationId={conversationId}>
      <ChatContent conversationId={conversationId} />
    </ChatProvider>
  )
}
