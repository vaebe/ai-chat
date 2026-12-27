'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { toast } from 'sonner'
import { BookMark } from '@/components/brand'
import { useConversationStore } from './store/conversation-store'
import { useInputStore } from './store/input-store'
import { StandaloneMessageInput } from './components/standalone-message-input'
import { type PromptInputMessage } from '@/components/ai-elements/prompt-input'
import { nanoid } from 'nanoid'
import { createAiConversation } from '@/app/actions'
import { DEFAULT_CONVERSATION_NAME } from '@/lib/ai-constants'

export default function AIChatPage() {
  const startConversation = useConversationStore((state) => state.startConversation)
  const setInputText = useInputStore((state) => state.setInputText)
  const router = useRouter()
  const [creating, setCreating] = useState(false)

  const handleSubmit = async (message: PromptInputMessage) => {
    if (creating || (!message.text.trim() && !message.files.length)) return

    setCreating(true)
    try {
      const { code, data } = await createAiConversation({ name: DEFAULT_CONVERSATION_NAME, uid: nanoid() })
      if (code !== 0 || !data) throw new Error('创建对话失败')

      startConversation(data, { ...message, text: message.text || 'Sent with attachments' })
      setInputText('')
      router.replace(`/ai/${data.id}`)
    } catch (error) {
      toast.error('创建对话失败，请重试')
      // PromptInput 在提交失败时保留附件，方便直接重试。
      throw error
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex min-h-full animate-rise flex-col items-center justify-center pt-6 pb-16">
        <BookMark className="w-32 text-gold" />
        <h1 className="mt-5 mb-9 text-center text-3xl">有什么可以帮忙的？</h1>
        <StandaloneMessageInput onSubmit={handleSubmit} creating={creating} className="mx-auto w-[88%] max-w-[46rem]" />
      </div>
    </div>
  )
}
