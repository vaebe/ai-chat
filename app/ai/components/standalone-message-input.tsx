'use client'

import type { PromptInputMessage } from '@/components/ai-elements/prompt-input'
import { MessageComposer } from './message-composer'

interface StandaloneMessageInputProps {
  onSubmit: (message: PromptInputMessage) => Promise<void>
  creating: boolean
  className?: string
  placeholder?: string
}

export const StandaloneMessageInput = ({ creating, ...props }: StandaloneMessageInputProps) => (
  <MessageComposer disabled={creating} status={creating ? 'submitted' : 'ready'} {...props} />
)
