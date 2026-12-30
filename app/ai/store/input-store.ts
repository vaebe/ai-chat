import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { listChatModels } from '@/app/api/chat/model-catalog'
import type { ReasoningEffort } from '@/app/ai/reasoning'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'

export type ChatModel = Awaited<ReturnType<typeof listChatModels>>[number]

interface InputState {
  drafts: Record<string, string>
  draftScopes: Record<string, KnowledgeScope>
  selectedModel: string
  reasoningByModel: Partial<Record<string, ReasoningEffort>>
  webSearchEnabled: boolean
  models: ChatModel[]
}

interface InputActions {
  setInputText: (id: string, inputText: string, scope?: KnowledgeScope) => void
  setSelectedModel: (selectedModel: string) => void
  setReasoningEffort: (effort: ReasoningEffort | undefined) => void
  setWebSearchEnabled: (webSearchEnabled: boolean) => void
  setModels: (models: ChatModel[]) => void
}

const defaultModel: ChatModel = {
  id: 'deepseek/deepseek-v4.1-flash-1214',
  name: 'DeepSeek V4.1 Flash 1214',
  brand: 'deepseek',
  provider: 'baseten',
  reasoningEfforts: ['none', 'low', 'high', 'max']
}

const defaultState: InputState = {
  drafts: {},
  draftScopes: {},
  selectedModel: defaultModel.id,
  reasoningByModel: {},
  webSearchEnabled: false,
  models: [defaultModel]
}

export function selectReasoningOptions({ selectedModel, models }: InputState) {
  return models.find((model) => model.id === selectedModel)?.reasoningEfforts
}

export function selectReasoningEffort(state: InputState) {
  const effort = state.reasoningByModel[state.selectedModel]
  return effort && selectReasoningOptions(state)?.includes(effort) ? effort : undefined
}

export const useInputStore = create<InputState & InputActions>()(
  persist(
    (set) => ({
      ...defaultState,

      setInputText: (id, inputText, scope) =>
        set(({ drafts, draftScopes }) => {
          const next = { ...drafts }
          if (inputText) next[id] = inputText
          else delete next[id]
          if (!id.startsWith('new:')) return { drafts: next }
          const scopes = { ...draftScopes }
          if (inputText && scope) scopes[id] = scope
          else delete scopes[id]
          return { drafts: next, draftScopes: scopes }
        }),

      setSelectedModel: (selectedModel: string) => set({ selectedModel }),

      setReasoningEffort: (effort) =>
        set((state) => ({ reasoningByModel: { ...state.reasoningByModel, [state.selectedModel]: effort } })),

      setWebSearchEnabled: (webSearchEnabled: boolean) => set({ webSearchEnabled }),

      setModels: (models: ChatModel[]) => set({ models })
    }),
    {
      name: 'ai-input-store',
      partialize: ({ selectedModel, reasoningByModel }) => ({ selectedModel, reasoningByModel })
    }
  )
)
