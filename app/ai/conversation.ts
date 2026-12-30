import type { FieldOutputTypes } from '@/prisma/contract.d'
import type { ReasoningEffort } from '@/app/ai/reasoning'
import type { PromptInputMessage } from '@/components/ai-elements/prompt-input'

export const DEFAULT_CONVERSATION_NAME = 'New Chat'

export type AiConversation = FieldOutputTypes['public']['AiConversation']
export type ConversationListItem = Pick<AiConversation, 'id' | 'name'>
export type AiMessage = FieldOutputTypes['public']['AiMessage']
export type ChatDraft = PromptInputMessage & {
  publicQuery?: string
  model: string
  reasoningEffort?: ReasoningEffort
  webSearchEnabled: boolean
}
