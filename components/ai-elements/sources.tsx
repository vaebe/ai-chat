'use client'

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'
import { BookIcon, ChevronDownIcon } from 'lucide-react'
import type { ComponentProps } from 'react'

export type SourcesProps = ComponentProps<typeof Collapsible>

export const Sources = ({ className, ...props }: SourcesProps) => (
  <Collapsible className={cn('not-prose text-sm text-gold', className)} {...props} />
)

export type SourcesTriggerProps = ComponentProps<typeof CollapsibleTrigger> & {
  count: number
}

export const SourcesTrigger = ({ className, count, children, ...props }: SourcesTriggerProps) => (
  <CollapsibleTrigger
    className={cn(
      'group flex min-h-10 w-full items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-[15px] font-medium transition-colors hover:bg-gold/10 hover:text-foreground dark:bg-gold/10 dark:hover:bg-gold/15',
      className
    )}
    {...props}
  >
    {children ?? '来源'}
    <span className="ml-auto text-[13px] font-normal tabular-nums">{count} 条引用</span>
    <ChevronDownIcon className="ml-1 size-4 shrink-0 transition-transform group-data-panel-open:rotate-180" />
  </CollapsibleTrigger>
)

export type SourcesContentProps = ComponentProps<typeof CollapsibleContent>

export const SourcesContent = ({ className, ...props }: SourcesContentProps) => (
  <CollapsibleContent
    className={cn(
      'mt-2 flex min-w-0 flex-col gap-2 px-3 py-1 transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0',
      className
    )}
    {...props}
  />
)

export type SourceProps = ComponentProps<'a'>

export const Source = ({ href, title, children, ...props }: SourceProps) => (
  <a
    className="flex items-center gap-2 text-secondary-foreground underline-offset-4 hover:underline"
    href={href}
    rel="noreferrer"
    target="_blank"
    {...props}
  >
    {children ?? (
      <>
        <BookIcon className="size-4 shrink-0 text-gold" />
        <span className="min-w-0 wrap-anywhere">{title}</span>
      </>
    )}
  </a>
)
