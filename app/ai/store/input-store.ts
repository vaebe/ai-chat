import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { ChatModel, InputState, InputActions } from '@/types/ai'

const DefaultModels: ChatModel = {
  id: 'deepseek/deepseek-v4.1-flash-1214',
  name: 'DeepSeek V4.1 Flash 1214',
  description:
    "DeepSeek V4.1 Flash 1214 is DeepSeek's December 2026 upgrade of the 1017 checkpoint, served by Baseten. It makes parallel tool calls so coding agents finish tasks in fewer round trips, and supports text and image input, reasoning, structured outputs, and automatic prefix caching with a 1,048,576-token context window.",
  specification: {
    specificationVersion: 'v4',
    provider: 'baseten',
    modelId: 'deepseek/deepseek-v4.1-flash-1214'
  },
  modelType: 'language',
  reasoningEfforts: ['none', 'low', 'high', 'max'],
  pricing: {
    input: '0.00000025',
    output: '0.000001',
    cachedInputTokens: '0.000000005'
  }
}

const defaultState: InputState = {
  inputText: '',
  selectedModel: 'deepseek/deepseek-v4.1-flash-1214',
  reasoningByModel: {},
  webSearchEnabled: false,
  models: [DefaultModels]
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

      setInputText: (inputText: string) => set({ inputText }),

      setSelectedModel: (selectedModel: string) => set({ selectedModel }),

      setReasoningEffort: (effort) =>
        set((state) => ({ reasoningByModel: { ...state.reasoningByModel, [state.selectedModel]: effort } })),

      setWebSearchEnabled: (webSearchEnabled: boolean) => set({ webSearchEnabled }),

      setModels: (models: ChatModel[]) => set({ models }),

      resetInputState: () => set(defaultState)
    }),
    {
      name: 'ai-input-store',
      partialize: ({ selectedModel, reasoningByModel }) => ({ selectedModel, reasoningByModel })
    }
  )
)
