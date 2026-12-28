import { useRouter, useParams } from 'next/navigation'
import { useConversationStore } from '@/app/ai/store/conversation-store'
import { useInputStore } from '@/app/ai/store/input-store'
import { removeAiConversation, updateAiConversation } from '@/app/ai/server/conversations'
import type { AiConversation } from '@/app/ai/conversation'
import { toast } from 'sonner'

export function useOperations() {
  const router = useRouter()
  const { id } = useParams()
  const removeFromStore = useConversationStore((state) => state.removeConversation)
  const renameConversation = useConversationStore((state) => state.renameConversation)

  async function removeConversation(conversation: AiConversation) {
    try {
      const res = await removeAiConversation(conversation.id)

      if (res.code === 0) {
        removeFromStore(conversation.id)
        useInputStore.getState().setInputText(conversation.id, '')
        // 如果删除的是当前对话，跳转到首页
        if (conversation.id === id) {
          router.push('/ai')
        }
      } else {
        toast.error('删除对话失败!')
      }
    } catch (error) {
      toast.error('删除对话失败!')
      console.error('删除对话失败:', error)
    }
  }

  async function updateConversation(conversation: AiConversation, name: string) {
    renameConversation(conversation.id, name)

    try {
      const res = await updateAiConversation({ id: conversation.id, name })
      if (res.code !== 0) throw new Error(res.msg)
    } catch (error) {
      renameConversation(conversation.id, conversation.name, name)
      toast.error('更新对话失败!')
      console.error('更新对话失败:', error)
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
