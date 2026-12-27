'use client'

import { useChatContext } from '@/app/ai/context/chat-context'
import { useChat } from '@ai-sdk/react'
import { useInputStore } from '@/app/ai/store/input-store'
import type { PromptInputMessage } from '@/components/ai-elements/prompt-input'
import { MessageComposer } from '../../components/message-composer'

interface ChatMessageInputProps {
  className?: string
  placeholder?: string
}

export function ChatMessageInput({ className, placeholder }: ChatMessageInputProps) {
  const { chat } = useChatContext()
  const { status, stop, sendMessage } = useChat({ chat })

  const setInputText = useInputStore((state) => state.setInputText)

  const handleSubmit = (message: PromptInputMessage) => {
    if (!message.text.trim() && !message.files.length) return

    sendMessage({
      text: message.text || 'Sent with attachments',
      files: message.files
    })
    setInputText('')
  }

  return (
    <MessageComposer
      onSubmit={handleSubmit}
      status={status}
      onStop={stop}
      className={className}
      placeholder={placeholder}
      compact
    />
  )
}
