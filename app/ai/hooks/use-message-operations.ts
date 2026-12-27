import { useConversationStore } from '../store/conversation-store'
import { useUIStore } from '../store/ui-store'
import { generateAiConversationTitle, getAiMessages } from '@/app/actions'
import { DEFAULT_CONVERSATION_NAME } from '@/lib/ai-constants'
import type { UseMessageOperationsReturn, ApiResponse, AiMessage } from '@/types/ai'
import { UIMessage } from 'ai'

export function useMessageOperations(): UseMessageOperationsReturn {
  const setCurrentConversation = useConversationStore((state) => state.setCurrentConversation)
  const renameConversation = useConversationStore((state) => state.renameConversation)
  const setMessagesLoading = useUIStore((state) => state.setMessagesLoading)

  const fetchMessages = async (conversationId: string): Promise<ApiResponse<AiMessage[]>> => {
    setMessagesLoading(true)

    try {
      const { code, msg, data } = await getAiMessages(conversationId)
      if (code !== 0 || !data) return { code, msg }

      const { messages, ...conversation } = data
      setCurrentConversation(conversation)
      return { code, msg, data: messages }
    } finally {
      setMessagesLoading(false)
    }
  }

  const generateConversationTitle = async (conversationId: string) => {
    try {
      const res = await generateAiConversationTitle(conversationId)

      if (res.code === 0 && res.data?.name) {
        renameConversation(conversationId, res.data.name, DEFAULT_CONVERSATION_NAME)
      }
    } catch (error) {
      console.error('生成对话标题失败:', error)
    }
  }

  const processMessages = (messages: AiMessage[]): UIMessage[] => {
    return messages.map((item: AiMessage) => ({
      parts: JSON.parse(item.parts),
      metadata: JSON.parse(item.metadata ?? '{}'),
      role: item.role,
      id: item.id
    })) as UIMessage[]
  }

  return {
    fetchMessages,
    generateConversationTitle,
    processMessages
  }
}
