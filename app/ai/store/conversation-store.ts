import { create } from 'zustand'
import type { AiConversation, ChatDraft } from '@/app/ai/conversation'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'

type PendingMessage = { message: ChatDraft; scope: AiConversation & KnowledgeScope }

interface ConversationState {
  accountId?: string
  conversationList: AiConversation[]
  conversationListStatus: 'idle' | 'loading' | 'success' | 'error'
  hasMoreConversations: boolean
  currentConversation: AiConversation | null
  pendingFirstMessages: Map<string, PendingMessage>
  failedDrafts: Record<string, { turnId: string; draft: ChatDraft }[]>
}

interface ConversationActions {
  setCurrentConversation: (conversation: AiConversation) => void
  renameConversation: (id: string, name: string, expectedName?: string) => void
  removeConversation: (id: string) => void
  startConversation: (conversation: AiConversation & KnowledgeScope, message: ChatDraft) => void
  takeFirstMessage: (conversationId: string) => PendingMessage | undefined
  fetchConversationList: (loadMore?: boolean) => Promise<void>
  keepFailedDraft: (accountId: string, id: string, turnId: string, draft: ChatDraft) => void
  dismissFailedDraft: (id: string, turnId: string) => void
  resetConversationState: (accountId?: string) => void
}

const defaultState: ConversationState = {
  conversationList: [],
  conversationListStatus: 'idle',
  hasMoreConversations: false,
  currentConversation: null,
  pendingFirstMessages: new Map(),
  failedDrafts: {}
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
    set((state) => {
      const failedDrafts = { ...state.failedDrafts }
      delete failedDrafts[id]
      const pendingFirstMessages = new Map(state.pendingFirstMessages)
      pendingFirstMessages.delete(id)
      return {
        pendingFirstMessages,
        failedDrafts,
        conversationList: state.conversationList.filter((item) => item.id !== id),
        currentConversation: state.currentConversation?.id === id ? null : state.currentConversation
      }
    }),

  // 未发送的原稿只留在当前账号内存中，避免覆盖后来输入的新内容。
  keepFailedDraft: (accountId, id, turnId, draft) =>
    set((state) => {
      if (accountId !== state.accountId) return state
      const existing = state.failedDrafts[id] ?? []
      if (existing.some((entry) => entry.turnId === turnId)) return state
      return { failedDrafts: { ...state.failedDrafts, [id]: [...existing, { turnId, draft }] } }
    }),

  dismissFailedDraft: (id, turnId) =>
    set(({ failedDrafts }) => {
      const next = { ...failedDrafts }
      next[id] = (next[id] ?? []).filter((entry) => entry.turnId !== turnId)
      if (!next[id].length) delete next[id]
      return { failedDrafts: next }
    }),

  startConversation: (conversation, message) =>
    set((state) => ({
      conversationList: [conversation, ...state.conversationList],
      pendingFirstMessages: new Map(state.pendingFirstMessages).set(conversation.id, { message, scope: conversation })
    })),

  takeFirstMessage: (conversationId) => {
    const pending = get().pendingFirstMessages.get(conversationId)
    if (!pending) return

    // 只让目标会话取走首条消息，发送前就清空，避免切换会话时重复发送。
    const pendingFirstMessages = new Map(get().pendingFirstMessages)
    pendingFirstMessages.delete(conversationId)
    set({ pendingFirstMessages, currentConversation: pending.scope })
    return pending
  },

  fetchConversationList: async (loadMore = false) => {
    const { conversationList, conversationListStatus, hasMoreConversations, accountId } = get()
    if (conversationListStatus === 'loading' || (loadMore && !hasMoreConversations)) return

    // 新建或删除对话会改变已加载的条数，按当前位置继续取，避免跨页漏项。
    const offset = loadMore ? conversationList.length : 0
    set({ conversationListStatus: 'loading', hasMoreConversations: loadMore })

    try {
      const { getAiConversationList } = await import('@/app/ai/actions')
      const res = await getAiConversationList({ offset })
      if (get().accountId !== accountId) return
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
      if (get().accountId !== accountId) return
      set({ conversationListStatus: 'error' })
      console.error('获取对话列表失败:', error)
    }
  },

  resetConversationState: (accountId) => set({ ...defaultState, accountId })
}))
