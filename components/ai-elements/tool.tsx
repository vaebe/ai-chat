'use client'

import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'
import type { ToolUIPart } from 'ai'
import { CheckCircleIcon, ChevronDownIcon, CircleIcon, ClockIcon, WrenchIcon, XCircleIcon } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { isValidElement } from 'react'
import { CodeBlock } from './code-block'

export type ToolProps = ComponentProps<typeof Collapsible>

export const Tool = ({ className, ...props }: ToolProps) => (
  <Collapsible className={cn('not-prose mb-4 w-full rounded-xl border bg-card', className)} {...props} />
)

export type ToolHeaderProps = {
  title?: string
  badge?: string
  type: ToolUIPart['type']
  state: ToolUIPart['state']
  className?: string
}

export const getStatusBadge = (status: ToolUIPart['state'], badge?: string) => {
  const labels: Record<ToolUIPart['state'], string> = {
    'input-streaming': 'Pending',
    'input-available': 'Running',
    'approval-requested': 'Awaiting Approval',
    'approval-responded': 'Responded',
    'output-available': 'Completed',
    'output-error': 'Error',
    'output-denied': 'Denied'
  }

  const icons: Record<ToolUIPart['state'], ReactNode> = {
    'input-streaming': <CircleIcon className="size-4" />,
    'input-available': <ClockIcon className="size-4 text-gold" />,
    'approval-requested': <ClockIcon className="size-4 text-gold" />,
    'approval-responded': <CheckCircleIcon className="size-4 text-gold" />,
    'output-available': <CheckCircleIcon className="size-4 text-success" />,
    'output-error': <XCircleIcon className="size-4 text-destructive" />,
    'output-denied': <XCircleIcon className="size-4 text-destructive" />
  }

  return (
    <Badge className="gap-1.5 rounded-sm text-xs" variant="secondary">
      {!badge && icons[status]}
      {badge ?? labels[status]}
    </Badge>
  )
}

export const ToolHeader = ({ className, title, badge, type, state, ...props }: ToolHeaderProps) => (
  <CollapsibleTrigger
    className={cn('group flex w-full items-center justify-between gap-3 rounded-xl p-3 hover:bg-accent', className)}
    {...props}
  >
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <WrenchIcon className="size-4 shrink-0 text-gold" />
      <span className="min-w-0 text-sm font-medium wrap-anywhere">{title ?? type.split('-').slice(1).join('-')}</span>
      {getStatusBadge(state, badge)}
    </span>
    <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-180" />
  </CollapsibleTrigger>
)

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>

export const ToolContent = ({ className, ...props }: ToolContentProps) => (
  <CollapsibleContent
    className={cn('border-t transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0', className)}
    {...props}
  />
)

export type ToolInputProps = ComponentProps<'div'> & {
  input: ToolUIPart['input']
}

export const ToolInput = ({ className, input, ...props }: ToolInputProps) => (
  <div className={cn('space-y-2 overflow-hidden p-4', className)} {...props}>
    <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">Parameters</h4>
    <div className="rounded-md bg-muted/50">
      <CodeBlock code={JSON.stringify(input, null, 2)} language="json" />
    </div>
  </div>
)

export type ToolOutputProps = ComponentProps<'div'> & {
  output: ToolUIPart['output']
  errorText: ToolUIPart['errorText']
}

export const ToolOutput = ({ className, output, errorText, ...props }: ToolOutputProps) => {
  if (!(output || errorText)) {
    return null
  }

  let Output = <div>{output as ReactNode}</div>

  if (typeof output === 'object' && !isValidElement(output)) {
    Output = <CodeBlock code={JSON.stringify(output, null, 2)} language="json" />
  } else if (typeof output === 'string') {
    Output = <CodeBlock code={output} language="json" />
  }

  return (
    <div className={cn('space-y-2 p-4', className)} {...props}>
      <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
        {errorText ? 'Error' : 'Result'}
      </h4>
      <div
        className={cn(
          'overflow-x-auto rounded-md text-xs [&_table]:w-full',
          errorText ? 'bg-destructive/10 text-destructive' : 'bg-muted/50 text-foreground'
        )}
      >
        {errorText && <div>{errorText}</div>}
        {Output}
      </div>
    </div>
  )
}
