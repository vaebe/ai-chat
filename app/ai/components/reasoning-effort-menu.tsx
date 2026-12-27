'use client'

import { BrainIcon, ChevronDownIcon } from 'lucide-react'
import {
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuTrigger
} from '@/components/ai-elements/prompt-input'
import { DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu'
import type { ReasoningEffort } from '@/lib/ai-reasoning'
import { selectReasoningEffort, selectReasoningOptions, useInputStore } from '../store/input-store'

const effortLabels = {
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最高'
} satisfies Record<ReasoningEffort, string>

export function ReasoningEffortMenu() {
  const efforts = useInputStore(selectReasoningOptions)
  const effort = useInputStore(selectReasoningEffort)
  const setEffort = useInputStore((state) => state.setReasoningEffort)
  if (!efforts?.length) return null

  const label = effort ? effortLabels[effort] : '默认'
  return (
    <PromptInputActionMenu>
      <PromptInputActionMenuTrigger
        aria-label={`思考强度，${label}`}
        title={`思考强度，${label}`}
        className="h-9 gap-1.5 px-2 font-normal"
      >
        <BrainIcon data-icon="inline-start" className={effort ? 'text-gold' : undefined} />
        <span>{effort ? `思考 · ${label}` : '思考'}</span>
        <ChevronDownIcon data-icon="inline-end" className="text-muted-foreground" />
      </PromptInputActionMenuTrigger>
      <PromptInputActionMenuContent side="top" align="end" className="w-44">
        <DropdownMenuLabel>思考强度</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={effort ?? 'default'}
          onValueChange={(value) => setEffort(value === 'default' ? undefined : value)}
        >
          <DropdownMenuRadioItem value="default" closeOnClick>
            模型默认
          </DropdownMenuRadioItem>
          {efforts.map((value) => (
            <DropdownMenuRadioItem key={value} value={value} closeOnClick>
              {effortLabels[value]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </PromptInputActionMenuContent>
    </PromptInputActionMenu>
  )
}
