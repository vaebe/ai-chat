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

  async function updateConversation(conversation: ConversationListItem, name: string) {
    const { accountId } = useConversationStore.getState()
    renameConversation(conversation.id, name)

    try {
      await updateAiConversation(conversation.id, { name })
    } catch (error) {
      if (accountId !== useConversationStore.getState().accountId) return
      renameConversation(conversation.id, conversation.name, name)
      toast.error(error instanceof Error ? error.message : '更新对话失败')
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
