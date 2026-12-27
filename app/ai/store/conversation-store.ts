import { create } from 'zustand'
import { getAiConversationList } from '@/app/actions'
import type { ConversationState, ConversationActions, AiConversation } from '@/types/ai'

const defaultState: ConversationState = {
  conversationList: [],
  conversationListLoading: false,
  curConversationId: '',
  pendingFirstMessage: null
}

export const useConversationStore = create<ConversationState & ConversationActions>((set, get) => ({
  ...defaultState,

  setConversationList: (conversationList: Array<AiConversation>) => set({ conversationList }),

  updateConversationList: (updater: (list: Array<AiConversation>) => Array<AiConversation>) =>
    set((state) => ({
      conversationList: updater(state.conversationList)
    })),

  setConversationListLoading: (conversationListLoading: boolean) => set({ conversationListLoading }),

  setCurConversationId: (curConversationId: string) => set({ curConversationId }),

  startConversation: (conversation, message) =>
    set((state) => ({
      conversationList: [conversation, ...state.conversationList],
      pendingFirstMessage: { conversationId: conversation.id, message }
    })),

  takeFirstMessage: (conversationId) => {
    const pending = get().pendingFirstMessage
    if (pending?.conversationId !== conversationId) return

    // 只让目标会话取走首条消息，发送前就清空，避免切换会话时重复发送。
    set({ pendingFirstMessage: null })
    return pending.message
  },

  fetchConversationList: async () => {
    set({ conversationListLoading: true })

    try {
      const res = await getAiConversationList()
      const list = res.code === 0 ? res.data?.list || [] : []

      set({
        conversationList: list,
        conversationListLoading: false
      })
    } catch (error) {
      set({
        conversationListLoading: false
      })
      console.error('获取对话列表失败:', error)
    }
  },

  resetConversationState: () => set(defaultState)
}))
