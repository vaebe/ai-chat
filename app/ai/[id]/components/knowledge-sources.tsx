import { useCallback } from 'react'
import { BookOpenText, ChevronDown, Globe } from 'lucide-react'
import type { KnowledgeCitation } from '@/app/ai/knowledge/types'
import { readExcerpt } from '@/app/ai/knowledge/api'
import { documentLocation, excerptUnavailable } from '@/app/ai/knowledge/excerpts'
import type { WebSource } from '@/app/ai/knowledge/citation-text'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogHeader } from '@/components/ui/dialog'
import { Source, Sources, SourcesContent, SourcesTrigger } from '@/components/ai-elements/sources'
import { useResource, ResourceStatus } from '@/app/ai/components/resource'

export function KnowledgeSources({
  items,
  open
}: {
  items: KnowledgeCitation[]
  open: (source: KnowledgeCitation) => void
}) {
  return (
    <Sources className="mt-3 mb-1">
      <SourcesTrigger count={items.length}>
        <BookOpenText className="size-4" />
        参考资料 · {items.length}
        <ChevronDown className="size-4 transition-transform group-data-panel-open:rotate-180" />
      </SourcesTrigger>
      <SourcesContent>
        {items.map((source) => (
          <button
            key={source.ref}
            type="button"
            onClick={() => open(source)}
            className="flex min-w-0 items-baseline gap-2 text-left text-secondary-foreground hover:text-gold hover:underline"
          >
            <span className="shrink-0 text-gold">〔{source.order}〕</span>
            <span className="wrap-anywhere">
              {source.name} {documentLocation(source)}
            </span>
          </button>
        ))}
      </SourcesContent>
    </Sources>
  )
}

export function WebSources({ items }: { items: WebSource[] }) {
  return (
    <Sources className="mt-3 mb-1">
      <SourcesTrigger count={items.length}>
        <Globe className="size-4" />
        网页来源 · {items.length}
        <ChevronDown className="size-4 transition-transform group-data-panel-open:rotate-180" />
      </SourcesTrigger>
      <SourcesContent>
        {items.map(({ order, url, title }) => (
          <Source key={order} href={url} title={title}>
            <span className="shrink-0 text-gold">〔网{order}〕</span>
            <span className="min-w-0 wrap-anywhere">{title}</span>
          </Source>
        ))}
      </SourcesContent>
    </Sources>
  )
}

export function CitationPreview({
  messageId,
  source,
  close
}: {
  messageId: string
  source: KnowledgeCitation
  close: () => void
}) {
  const load = useCallback(() => readExcerpt('citations', messageId, source.ref), [messageId, source.ref])
  const { data, error, refresh } = useResource(load)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="top-0 right-0 left-auto flex h-dvh max-w-[min(36rem,48vw)] translate-x-0 translate-y-0 flex-col rounded-none bg-card p-7 shadow-panel">
        <DialogHeader className="mt-3 border-b pb-5">
          <DialogTitle className="pr-6 font-serif text-xl leading-normal wrap-anywhere">
            〔{source.order}〕{data?.name ?? source.name}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {documentLocation(data ?? source) || '原文片段'}
          </DialogDescription>
        </DialogHeader>
        {data ? (
          <>
            {data.outdated && <p className="text-sm text-gold">引用旧版 · 文档已更新，以下为回答时的原文。</p>}
            <pre className="min-h-0 flex-1 overflow-y-auto pr-2 font-sans text-[15px] leading-8 wrap-anywhere whitespace-pre-wrap">
              {data.text}
            </pre>
          </>
        ) : excerptUnavailable(error) ? (
          <p className="py-8 text-center text-muted-foreground" role="alert">
            来源不可用
          </p>
        ) : (
          <ResourceStatus error={error} refresh={refresh} />
        )}
      </DialogContent>
    </Dialog>
  )
}
