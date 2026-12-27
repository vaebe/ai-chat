'use client'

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
  type PromptInputMessage,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  PromptInputFooter,
  usePromptInputAttachments
} from '@/components/ai-elements/prompt-input'
import { ModelSelectorDropdown } from './model-selector-dropdown'
import { GlobeIcon } from 'lucide-react'
import { type ChangeEvent } from 'react'
import { useInputStore } from '@/app/ai/store/input-store'

interface StandaloneMessageInputProps {
  onSubmit: (message: PromptInputMessage) => Promise<void>
  creating: boolean
  className?: string
  placeholder?: string
}

function FirstMessageSubmit({ creating }: { creating: boolean }) {
  const inputText = useInputStore((state) => state.inputText)
  const { files } = usePromptInputAttachments()
  return (
    <PromptInputSubmit
      status={creating ? 'submitted' : 'ready'}
      disabled={creating || (!inputText.trim() && !files.length)}
    />
  )
}

export const StandaloneMessageInput = ({
  onSubmit,
  creating,
  className,
  placeholder = '询问任何问题？'
}: StandaloneMessageInputProps) => {
  const inputText = useInputStore((state) => state.inputText)
  const webSearchEnabled = useInputStore((state) => state.webSearchEnabled)
  const setInputText = useInputStore((state) => state.setInputText)
  const setWebSearchEnabled = useInputStore((state) => state.setWebSearchEnabled)

  const handleTextChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    setInputText(e.target.value)
  }

  const handleWebSearchToggle = () => {
    setWebSearchEnabled(!webSearchEnabled)
  }

  return (
    <PromptInput onSubmit={onSubmit} className={className} globalDrop multiple>
      <PromptInputBody>
        <PromptInputAttachments>{(attachment) => <PromptInputAttachment data={attachment} />}</PromptInputAttachments>
        <PromptInputTextarea
          onChange={handleTextChange}
          value={inputText}
          placeholder={placeholder}
          disabled={creating}
        />
      </PromptInputBody>
      <PromptInputFooter>
        <PromptInputTools>
          <PromptInputActionMenu>
            <PromptInputActionMenuTrigger />
            <PromptInputActionMenuContent>
              <PromptInputActionAddAttachments />
            </PromptInputActionMenuContent>
          </PromptInputActionMenu>

          <PromptInputButton
            className="cursor-pointer"
            onClick={handleWebSearchToggle}
            variant={webSearchEnabled ? 'default' : 'ghost'}
          >
            <GlobeIcon size={16} />
            <span>搜索</span>
          </PromptInputButton>

          <ModelSelectorDropdown />
        </PromptInputTools>

        <FirstMessageSubmit creating={creating} />
      </PromptInputFooter>
    </PromptInput>
  )
}
