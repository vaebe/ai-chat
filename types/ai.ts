import type { FieldOutputTypes } from '@/prisma/contract.d'
import type { ReasoningEffort } from '@/lib/ai-reasoning'
import type { PromptInputMessage } from '@/components/ai-elements/prompt-input'
import type { UIMessage } from 'ai'
import { type GatewayLanguageModelEntry } from '@ai-sdk/gateway'

export type AiConversation = FieldOutputTypes['public']['AiConversation']
export type AiMessage = FieldOutputTypes['public']['AiMessage']

// 对话相关类型
export interface ConversationState {
  conversationList: AiConversation[]
  conversationListStatus: 'idle' | 'loading' | 'success' | 'error'
  hasMoreConversations: boolean
  currentConversation: AiConversation | null
  pendingFirstMessage: { conversationId: string; message: PromptInputMessage } | null
}

export interface ConversationActions {
  setCurrentConversation: (conversation: AiConversation) => void
  renameConversation: (id: string, name: string, expectedName?: string) => void
  removeConversation: (id: string) => void
  startConversation: (conversation: AiConversation, message: PromptInputMessage) => void
  takeFirstMessage: (conversationId: string) => PromptInputMessage | undefined
  fetchConversationList: (loadMore?: boolean) => Promise<void>
  resetConversationState: () => void
}

// 输入相关类型
export type ChatModel = GatewayLanguageModelEntry & {
  specification: { apiProvider?: string }
  reasoningEfforts: ReasoningEffort[]
}

export interface InputState {
  inputText: string
  selectedModel: string
  reasoningByModel: Partial<Record<string, ReasoningEffort>>
  webSearchEnabled: boolean
  models: ChatModel[]
}

export interface InputActions {
  setInputText: (inputText: string) => void
  setSelectedModel: (selectedModel: string) => void
  setReasoningEffort: (effort: ReasoningEffort | undefined) => void
  setWebSearchEnabled: (webSearchEnabled: boolean) => void
  setModels: (models: ChatModel[]) => void
  resetInputState: () => void
}

// UI 相关类型
export interface UIState {
  showSidebar: boolean
  messagesLoading: boolean
}

export interface UIActions {
  setShowSidebar: (showSidebar: boolean) => void
  setMessagesLoading: (messagesLoading: boolean) => void
  resetUIState: () => void
}

// 消息相关类型
export interface MessageOperations {
  fetchMessages: (conversationId: string) => Promise<ApiResponse<AiMessage[]>>
  generateConversationTitle: (conversationId: string) => Promise<void>
  processMessages: (messages: AiMessage[]) => UIMessage[]
}

// API 响应类型
export interface ApiResponse<T = unknown> {
  code: number
  msg: string
  data?: T
}

export type PaginationResponse<T> = ApiResponse<{
  list: T[]
  total: number
  currentPage: number
  totalPages: number
}>

// 组件 Props 类型
export interface ConversationItemProps {
  item: AiConversation
  isActive: boolean
}

export interface ConversationOperationsProps {
  conversation: AiConversation
}

export interface MessageListProps {
  messages: UIMessage[]
  status: 'submitted' | 'streaming' | 'done'
  loading?: boolean
}

export interface IMessageProps {
  message: UIMessage
  messageIndex: number
  messagesLen: number
  isDone: boolean
  isLastMessage: boolean
}

export interface ToolsInfoProps {
  message: UIMessage
}

// Hook 返回类型
export interface UseConversationOperationsReturn {
  removeConversation: (conversation: AiConversation) => Promise<void>
  updateConversation: (conversation: AiConversation, name: string) => Promise<void>
  switchConversation: (conversationId: string) => void
}

export type UseMessageOperationsReturn = MessageOperations

// 工具相关类型
export interface WebSearchResult {
  title: string
  url: string
  content: string
  publishedDate?: string
}

export interface ToolConfig {
  enableWebSearch?: boolean
}

// 错误类型
export interface AppError extends Error {
  code?: number
  status?: number
}

// 表单验证类型
export interface CreateConversationForm {
  name: string
  uid: string
}

export interface UpdateConversationForm {
  name: string
  id: string
  desc?: string
}
