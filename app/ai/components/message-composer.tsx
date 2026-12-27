'use client'

import { GlobeIcon } from 'lucide-react'
import type { ChatStatus } from 'ai'
import {
  PromptInput,
  PromptInputActionAddAttachments,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuTrigger,
  PromptInputAttachment,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  type PromptInputMessage,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInputAttachments
} from '@/components/ai-elements/prompt-input'
import { useInputStore } from '../store/input-store'
import { ModelSelectorDropdown } from './model-selector-dropdown'
import { ReasoningEffortMenu } from './reasoning-effort-menu'

interface MessageComposerProps {
  onSubmit: (message: PromptInputMessage) => void | Promise<void>
  status: ChatStatus
  onStop?: () => void
  disabled?: boolean
  compact?: boolean
  className?: string
  placeholder?: string
}

function MessageSubmit({ status, onStop }: Pick<MessageComposerProps, 'status' | 'onStop'>) {
  const inputText = useInputStore((state) => state.inputText)
  const { files } = usePromptInputAttachments()
  const streaming = status === 'streaming'

  return (
    <PromptInputSubmit
      className="ml-1 rounded-full"
      status={status}
      type={streaming ? 'button' : 'submit'}
      disabled={status === 'submitted' || (!streaming && !inputText.trim() && !files.length)}
      onClick={streaming ? onStop : undefined}
    />
  )
}

export function MessageComposer({
  onSubmit,
  status,
  onStop,
  disabled,
  compact,
  className,
  placeholder = '询问任何问题？'
}: MessageComposerProps) {
  const inputText = useInputStore((state) => state.inputText)
  const setInputText = useInputStore((state) => state.setInputText)
  const webSearchEnabled = useInputStore((state) => state.webSearchEnabled)
  const setWebSearchEnabled = useInputStore((state) => state.setWebSearchEnabled)

  return (
    <PromptInput
      onSubmit={onSubmit}
      submitDisabled={status === 'submitted' || status === 'streaming'}
      className={className}
      globalDrop
      multiple
    >
      <PromptInputBody>
        <PromptInputAttachments>{(attachment) => <PromptInputAttachment data={attachment} />}</PromptInputAttachments>
        <PromptInputTextarea
          aria-label="输入消息"
          className={compact ? 'min-h-14' : 'min-h-18'}
          onChange={(event) => setInputText(event.target.value)}
          value={inputText}
          placeholder={placeholder}
          disabled={disabled}
        />
      </PromptInputBody>
      <PromptInputFooter>
        <PromptInputTools className="shrink-0 gap-2">
          <PromptInputActionMenu>
            <PromptInputActionMenuTrigger aria-label="添加附件" className="size-9" />
            <PromptInputActionMenuContent>
              <PromptInputActionAddAttachments label="添加文件" />
            </PromptInputActionMenuContent>
          </PromptInputActionMenu>

          <PromptInputButton
            aria-label="联网搜索"
            aria-pressed={webSearchEnabled}
            className="h-9 font-normal aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-gold has-[>svg]:px-2"
            onClick={() => setWebSearchEnabled(!webSearchEnabled)}
          >
            <GlobeIcon className="size-4" />
            <span>搜索</span>
          </PromptInputButton>
        </PromptInputTools>

        <PromptInputTools className="gap-3">
          <ModelSelectorDropdown />
          <ReasoningEffortMenu />
          <MessageSubmit status={status} onStop={onStop} />
        </PromptInputTools>
      </PromptInputFooter>
    </PromptInput>
  )
}
