import { create } from 'zustand'
import { getAiConversationList } from '@/app/actions'
import type { ConversationState, ConversationActions, AiConversation } from '@/types/ai'

const defaultState: ConversationState = {
  conversationList: [],
  conversationListStatus: 'idle',
  hasMoreConversations: false,
  currentConversation: null,
  pendingFirstMessage: null
}

export const useConversationStore = create<ConversationState & ConversationActions>((set, get) => ({
  ...defaultState,

  setCurrentConversation: (currentConversation) => set({ currentConversation }),

  renameConversation: (id, name, expectedName) => {
    const rename = (item: AiConversation) => {
      if (item.id !== id || (expectedName !== undefined && item.name !== expectedName)) return item
      return { ...item, name }
    }
    set((state) => ({
      conversationList: state.conversationList.map(rename),
      currentConversation: state.currentConversation && rename(state.currentConversation)
    }))
  },

  removeConversation: (id) =>
    set((state) => ({
      conversationList: state.conversationList.filter((item) => item.id !== id),
      currentConversation: state.currentConversation?.id === id ? null : state.currentConversation
    })),

  startConversation: (conversation, message) =>
    set((state) => ({
      conversationList: [conversation, ...state.conversationList],
      currentConversation: conversation,
      pendingFirstMessage: { conversationId: conversation.id, message }
    })),

  takeFirstMessage: (conversationId) => {
    const pending = get().pendingFirstMessage
    if (pending?.conversationId !== conversationId) return

    // 只让目标会话取走首条消息，发送前就清空，避免切换会话时重复发送。
    set({ pendingFirstMessage: null })
    return pending.message
  },

  fetchConversationList: async (loadMore = false) => {
    const { conversationList, conversationListStatus, hasMoreConversations } = get()
    if (conversationListStatus === 'loading' || (loadMore && !hasMoreConversations)) return

    // 新建或删除对话会改变已加载的条数，按当前位置继续取，避免跨页漏项。
    const offset = loadMore ? conversationList.length : 0
    set({ conversationListStatus: 'loading', hasMoreConversations: loadMore })

    try {
      const res = await getAiConversationList({ offset })
      if (res.code !== 0 || !res.data) {
        set({ conversationListStatus: 'error' })
        return
      }
      const { list, total } = res.data
      set((state) => {
        const previous = loadMore ? state.conversationList : []
        const ids = new Set(previous.map((item) => item.id))
        return {
          conversationList: [...previous, ...list.filter((item) => !ids.has(item.id))],
          hasMoreConversations: offset + list.length < total,
          conversationListStatus: 'success'
        }
      })
    } catch (error) {
      set({ conversationListStatus: 'error' })
      console.error('获取对话列表失败:', error)
    }
  },

  resetConversationState: () => set(defaultState)
}))
