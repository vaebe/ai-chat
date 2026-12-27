'use client'

import { createContext, useContext, ReactNode, useState } from 'react'
import { Chat } from '@ai-sdk/react'
import { DefaultChatTransport, UIMessage } from 'ai'
import { selectReasoningEffort, useInputStore } from '@/app/ai/store/input-store'
import { toast } from 'sonner'
import dayjs from 'dayjs'

interface ChatContextValue {
  chat: Chat<UIMessage>
  clearChat: () => void
}

const ChatContext = createContext<ChatContextValue | undefined>(undefined)

function createChat(conversationId: string) {
  return new Chat<UIMessage>({
    id: conversationId,
    transport: new DefaultChatTransport({
      api: '/api/chat',
      prepareSendMessagesRequest({ messages, id }) {
        const day = dayjs()
        const input = useInputStore.getState()
        return {
          body: {
            message: messages[messages.length - 1],
            id,
            timestamp: day.unix(),
            date: day.format('YYYY-MM-DD HH:mm:ss'),
            model: input.selectedModel,
            reasoningEffort: selectReasoningEffort(input),
            userTools: {
              enableWebSearch: input.webSearchEnabled
            }
          }
        }
      }
    }),
    onError: (error) => {
      toast.error(error.message || '发送消息失败，请重试')
    }
  })
}

interface ChatProviderProps {
  children: ReactNode
  conversationId: string
}

export function ChatProvider({ children, conversationId }: ChatProviderProps) {
  const [chat, setChat] = useState(() => createChat(conversationId))

  const clearChat = () => {
    setChat(createChat(conversationId))
  }

  return <ChatContext.Provider value={{ chat, clearChat }}>{children}</ChatContext.Provider>
}

export function useChatContext() {
  const context = useContext(ChatContext)
  if (!context) {
    throw new Error('useChatContext must be used within a ChatProvider')
  }
  return context
}
