import { create } from 'zustand'

interface UIState {
  showSidebar: boolean
  messagesLoading: boolean
}

interface UIActions {
  setShowSidebar: (showSidebar: boolean) => void
  setMessagesLoading: (messagesLoading: boolean) => void
  resetUIState: () => void
}

const defaultState: UIState = {
  showSidebar: true,
  messagesLoading: false
}

export const useUIStore = create<UIState & UIActions>((set) => ({
  ...defaultState,

  setShowSidebar: (showSidebar: boolean) => set({ showSidebar }),

  setMessagesLoading: (messagesLoading: boolean) => set({ messagesLoading }),

  resetUIState: () => set(defaultState)
}))
