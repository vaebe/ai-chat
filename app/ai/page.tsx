'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { toast } from 'sonner'
import { useConversationStore } from './store/conversation-store'
import { useInputStore } from './store/input-store'
import { StandaloneMessageInput } from './components/standalone-message-input'
import { type PromptInputMessage } from '@/components/ai-elements/prompt-input'
import { nanoid } from 'nanoid'
import { createAiConversation } from '@/app/actions'

export default function AIChatPage() {
  const startConversation = useConversationStore((state) => state.startConversation)
  const setInputText = useInputStore((state) => state.setInputText)
  const router = useRouter()
  const [creating, setCreating] = useState(false)

  const handleSubmit = async (message: PromptInputMessage) => {
    if (creating || (!message.text.trim() && !message.files.length)) return

    setCreating(true)
    try {
      const { code, data } = await createAiConversation({ name: 'New Chat', uid: nanoid() })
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
    <div className="flex flex-col h-screen w-full bg-white/10">
      <div className="w-full h-full flex flex-col items-center justify-center">
        <div className="text-3xl font-bold mb-10 text-center">有什么可以帮忙的？</div>

        <div className="flex justify-center p-2 md:w-8/12 mx-auto">
          <StandaloneMessageInput onSubmit={handleSubmit} creating={creating} className="w-full" />
        </div>
      </div>
    </div>
  )
}
