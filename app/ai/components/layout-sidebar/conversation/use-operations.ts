import { useRouter, useParams } from 'next/navigation'
import { useConversationStore } from '@/app/ai/store/conversation-store'
import { useInputStore } from '@/app/ai/store/input-store'
import { removeAiConversation, updateAiConversation } from '@/app/ai/api'
import type { ConversationListItem } from '@/app/ai/conversation'
import { toast } from 'sonner'

export function useOperations() {
  const router = useRouter()
  const { id } = useParams()
  const removeFromStore = useConversationStore((state) => state.removeConversation)
  const renameConversation = useConversationStore((state) => state.renameConversation)

  async function removeConversation(conversation: ConversationListItem) {
    const { accountId } = useConversationStore.getState()
    try {
      await removeAiConversation(conversation.id)
      if (accountId !== useConversationStore.getState().accountId) return
      removeFromStore(conversation.id)
      useInputStore.getState().setInputText(conversation.id, '')
      if (conversation.id === id) router.push('/ai')
    } catch (error) {
      if (accountId !== useConversationStore.getState().accountId) return
      toast.error(error instanceof Error ? error.message : '删除对话失败')
    }
  }

  async function updateConversation(conversationId: string, name: string) {
    const { accountId } = useConversationStore.getState()
    try {
      await updateAiConversation(conversationId, { name })
      if (accountId !== useConversationStore.getState().accountId) return false
      renameConversation(conversationId, name)
      return true
    } catch (error) {
      if (accountId === useConversationStore.getState().accountId) {
        toast.error(error instanceof Error ? error.message : '更新对话失败')
      }
      return false
    }
  }

  function switchConversation(conversationId: string) {
    if (id === conversationId) {
      return
    }
    router.push(`/ai/${conversationId}`)
  }

  return {
    removeConversation,
    updateConversation,
    switchConversation
  }
}
