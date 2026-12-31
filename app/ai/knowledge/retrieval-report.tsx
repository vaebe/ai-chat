import { useCallback, useEffect, useRef, useState } from 'react'
import { ChartColumn, ChevronRight, Search } from 'lucide-react'
import { readExcerpt, testRetrieval, type RetrievalTestResult } from './api'
import type { KnowledgeCitation, RetrievalPreview, RetrievalReport, UsageDetails } from '@/app/ai/knowledge/types'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ChunkList } from './document-viewer'
import { ResourceStatus, useResource } from '@/app/ai/components/resource'
import { documentLocation, excerptUnavailable } from './excerpts'
import { unselectedStatus } from './retrieval-status'

function Candidate({ messageId, chunkId }: { messageId: string; chunkId: string }) {
  const load = useCallback(() => readExcerpt('candidates', messageId, chunkId), [messageId, chunkId])
  const { data, error, refresh } = useResource(load)
  if (!data)
    return excerptUnavailable(error) ? (
      <p className="text-muted-foreground" role="alert">
        来源不可用
      </p>
    ) : (
      <ResourceStatus error={error} refresh={refresh} />
    )
  return (
    <>
      {data.outdated && <p className="mb-1 text-xs text-gold">文档已更新，以下为当时的原文。</p>}
      {data.text}
    </>
  )
}

type ChunkLocation = Pick<KnowledgeCitation, 'versionId' | 'chunkId'>

function Report({
  report,
  citations,
  onLocate,
  messageId
}: {
  report: RetrievalReport | RetrievalPreview
  citations?: KnowledgeCitation[]
  onLocate?: (item: ChunkLocation) => void
  messageId?: string
}) {
  const [expanded, setExpanded] = useState<string>()
  const selected = report.items.filter((item) => item.selected).length
  return (
    <section className="min-h-0 space-y-3 overflow-y-auto pr-2">
      <header className="flex flex-wrap items-baseline gap-2 text-xs text-muted-foreground">
        <span>候选 {report.items.length} 段</span>
        <span>
          {citations ? '送入模型' : '预计选用'} {selected} 段
        </span>
        {citations && <span>引用 {citations.length} 段</span>}
        {'allChunksSelected' in report && <span>{report.allChunksSelected ? '覆盖全部分片' : '未覆盖全部分片'}</span>}
        <span className="ml-auto">
          {report.elapsedMs} ms · 约 {report.estimatedTokens} tokens
        </span>
      </header>
      <ol className="divide-y border-y">
        {report.items.map((item: RetrievalReport['items'][number] | RetrievalPreview['items'][number], index) => {
          const preview = 'text' in item ? item : undefined
          const citation = citations?.find((ref) => ref.chunkId === item.chunkId && ref.versionId === item.versionId)
          const open = expanded === item.chunkId
          return (
            <li key={item.chunkId} className="flex items-start gap-3 py-3">
              <span className="pt-0.5 font-mono text-xs text-muted-foreground">
                {String(index + 1).padStart(2, '0')}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                  <strong className="min-w-0 font-medium wrap-anywhere">{item.name}</strong>
                  {preview?.ordinal !== undefined && (
                    <span className="shrink-0 text-xs text-muted-foreground">分片 {preview.ordinal + 1}</span>
                  )}
                  <span
                    className={`ml-auto max-w-[55%] text-right text-xs ${item.selected ? 'text-gold' : 'text-muted-foreground'}`}
                  >
                    {citation
                      ? `已引用〔${citation.order}〕`
                      : item.selected && messageId
                        ? '送入模型，未引用'
                        : item.selected && item.ref
                          ? `${item.reason} · ${item.ref}`
                          : item.reason}
                  </span>
                  {onLocate && (
                    <button
                      type="button"
                      className="flex shrink-0 items-center text-xs text-gold hover:underline"
                      onClick={() => onLocate({ chunkId: item.chunkId, versionId: item.versionId })}
                    >
                      查看分片
                      <ChevronRight className="size-3.5" />
                    </button>
                  )}
                </div>
                {documentLocation(item) && (
                  <p className="mt-0.5 text-xs wrap-anywhere text-muted-foreground">{documentLocation(item)}</p>
                )}
                {preview && <p className="mt-2 line-clamp-2 leading-6 wrap-anywhere">{preview.text}</p>}
                <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                  向量相似度 {Number(item.score).toFixed(4)} · 关键词得分 {Number(item.keywordScore).toFixed(4)}
                  {preview && <span className="text-foreground"> · 加权得分 {preview.relevance.toFixed(4)}</span>}
                </p>
                {messageId && (
                  <>
                    <button
                      type="button"
                      className="mt-1 text-xs text-gold hover:underline"
                      aria-expanded={open}
                      onClick={() => setExpanded(open ? undefined : item.chunkId)}
                    >
                      {open ? '收起原文' : '查看原文'}
                    </button>
                    {open && (
                      <div className="mt-2 rounded-lg bg-secondary p-3 leading-6 wrap-anywhere whitespace-pre-wrap">
                        <Candidate messageId={messageId} chunkId={item.chunkId} />
                      </div>
                    )}
                  </>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function Tokens({ usage }: { usage: UsageDetails }) {
  const labels = {
    system: '系统规则',
    tools: '工具',
    question: '问题',
    history: '历史',
    documents: '文档',
    summary: '摘要',
    web: '网页'
  }
  return (
    <section className="space-y-3">
      <p className="text-xs text-muted-foreground">预计上下文占用（tokens）</p>
      <dl className="grid grid-cols-7 gap-1 rounded-lg bg-secondary py-3 text-center text-xs">
        {Object.entries(labels).map(([key, label]) => (
          <div key={key}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="mt-1 font-mono text-sm">{usage[key as keyof typeof labels] ?? 0}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs">
        模型报告的实际用量　输入 {usage.inputTokens ?? '未知'} · 输出 {usage.outputTokens ?? '未知'} tokens
      </p>
    </section>
  )
}

export function TurnReport({
  messageId,
  report,
  citations,
  usage
}: {
  messageId: string
  report?: RetrievalReport
  citations: KnowledgeCitation[]
  usage?: UsageDetails
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-8 gap-1.5 text-xs font-normal text-muted-foreground"
        onClick={() => setOpen(true)}
      >
        <ChartColumn className="size-4" />
        本轮详情
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col gap-5">
          <DialogHeader>
            <DialogTitle>本轮详情</DialogTitle>
            <DialogDescription>根据回答时的记录展示。估算值仅供参考。</DialogDescription>
          </DialogHeader>
          {usage && <Tokens usage={usage} />}
          {report && <Report messageId={messageId} report={report} citations={citations} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

export function RetrievalTest({ baseId, onClose }: { baseId: string; onClose: () => void }) {
  const [location, setLocation] = useState<ChunkLocation>()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<RetrievalTestResult>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  async function search() {
    if (active.current || !query.trim()) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setBusy(true)
    setError('')
    setResult(undefined)
    try {
      const { data } = await testRetrieval({ baseId, query: query.trim() }, signal)
      if (!signal.aborted) setResult(data)
    } catch (error) {
      if (!signal.aborted) setError(error instanceof Error ? error.message : '检索失败，请重试')
    } finally {
      if (!signal.aborted) {
        active.current = null
        setBusy(false)
      }
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          active.current?.abort()
          onClose()
        }
      }}
    >
      <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col gap-4 p-6 data-nested-dialog-open:invisible">
        <DialogHeader>
          <DialogTitle>检索测试</DialogTitle>
          <DialogDescription>
            按加权得分排序，K1、K2… 表示预计送入模型的顺序。测试使用向量检索额度，不生成回答。
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void search()
          }}
        >
          <Input
            autoFocus
            aria-label="测试问题"
            placeholder="输入想查找的问题"
            maxLength={1800}
            value={query}
            disabled={busy}
            onChange={(event) => {
              setQuery(event.target.value)
              setResult(undefined)
              setError('')
            }}
          />
          <Button type="submit" disabled={busy || !query.trim()}>
            <Search />
            {busy ? '检索中…' : '检索'}
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {result && (
          <>
            <p role="status" className="text-xs text-muted-foreground">
              {result.report.items.some((item) => item.selected)
                ? (result.notice ?? '检索完成')
                : unselectedStatus(result.reason).title}
            </p>
            <Report report={result.report} onLocate={setLocation} />
          </>
        )}
      </DialogContent>
      {location && <ChunkList baseId={baseId} {...location} onClose={() => setLocation(undefined)} />}
    </Dialog>
  )
}
