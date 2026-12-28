'use client'

import { useCallback, useState } from 'react'
import dynamic from 'next/dynamic'
import { ArrowLeft, ArrowUpRight, LockKeyhole } from 'lucide-react'
import { listKnowledgeChunks, previewKnowledgeDocument } from '@/app/ai/knowledge/actions'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { ListedChunk } from '@/app/ai/knowledge/server/bases'
import { previewPageSize } from '@/app/ai/knowledge/import/limits'
import { documentLocation } from './documents'
import { ResourceStatus, useResource } from '@/app/ai/components/resource'

const Markdown = dynamic(() => import('streamdown').then((module) => module.Streamdown))

function PageControls({
  page,
  pages,
  go,
  label
}: {
  page: number
  pages: number
  go: (page: number) => void
  label: string
}) {
  if (pages <= 1) return null
  return (
    <form
      className="flex items-center justify-center gap-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        const target = Number(new FormData(event.currentTarget).get('page'))
        if (Number.isInteger(target) && target >= 1 && target <= pages) go(target)
      }}
    >
      <Button type="button" variant="outline" disabled={page <= 1} onClick={() => go(page - 1)}>
        上一页
      </Button>
      <Input
        type="number"
        name="page"
        aria-label={label}
        required
        min={1}
        max={pages}
        defaultValue={page}
        className="w-20"
      />
      <span>/ {pages} 页</span>
      <Button type="submit" variant="ghost">
        跳转
      </Button>
      <Button type="button" variant="outline" disabled={page >= pages} onClick={() => go(page + 1)}>
        下一页
      </Button>
    </form>
  )
}

type ViewerProps = { versionId: string; onClose: () => void }
type SourceProps = ViewerProps & { chunk?: ListedChunk }

function sourcePage(chunk?: ListedChunk) {
  if (!chunk) return 1
  if (chunk.page) return chunk.page
  // 预览分页遇到代理对时，整个字符都在下一页。
  const adjustment = /^[\uD800-\uDBFF]/.test(chunk.text) ? 1 : 0
  return Math.floor((chunk.startOffset + adjustment) / previewPageSize) + 1
}

function scrollToMatch(node: HTMLElement | null) {
  node?.scrollIntoView({ block: 'center' })
}

function SourceText({ text, startOffset, chunk }: { text: string; startOffset: number; chunk?: ListedChunk }) {
  if (!chunk) return text
  // PDF 按解析页读取，页内出现多次的相同内容只定位到页，避免标错。
  const start = chunk.page ? text.indexOf(chunk.text) : chunk.startOffset - startOffset
  if (chunk.page && (start < 0 || start !== text.lastIndexOf(chunk.text))) return text
  const from = Math.max(start, 0)
  const to = Math.min(start + chunk.text.length, text.length)
  if (to <= from || text.slice(from, to) !== chunk.text.slice(from - start, to - start)) return text
  return (
    <>
      {text.slice(0, from)}
      <mark className="bg-gold/25 text-inherit" ref={scrollToMatch}>
        {text.slice(from, to)}
      </mark>
      {text.slice(to)}
    </>
  )
}

export function Preview({ versionId, chunk, onClose }: SourceProps) {
  const [page, setPage] = useState(() => sourcePage(chunk))
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col p-6">
        {chunk && <Back onClick={onClose}>返回分片列表</Back>}
        <PreviewPage key={page} versionId={versionId} page={page} go={setPage} chunk={chunk} />
      </DialogContent>
    </Dialog>
  )
}

function PreviewPage({
  versionId,
  page,
  go,
  chunk
}: {
  versionId: string
  page: number
  go: (page: number) => void
  chunk?: ListedChunk
}) {
  const load = useCallback(() => previewKnowledgeDocument(versionId, page), [versionId, page])
  const { data, error, refresh } = useResource(load)
  const pages = data?.pages ?? 1
  return (
    <>
      <DialogHeader className="gap-1 pr-8">
        <DialogTitle className="truncate">{data?.name ?? '文档预览'}</DialogTitle>
        <DialogDescription>原文预览{pages > 1 && ` · 第 ${page} / ${pages} 页`}</DialogDescription>
      </DialogHeader>
      {!data ? (
        <ResourceStatus error={error} refresh={refresh} />
      ) : (
        <div className="min-h-0 overflow-y-auto rounded-lg bg-secondary/50 p-5 leading-7 wrap-anywhere">
          {!chunk && /\.md$/i.test(data.name) ? (
            <Markdown
              mode="static"
              skipHtml
              rehypePlugins={[]}
              controls={false}
              components={{ img: ({ alt }) => <span>{alt}</span>, a: ({ children }) => <span>{children}</span> }}
            >
              {data.text}
            </Markdown>
          ) : (
            <pre className="font-sans whitespace-pre-wrap">
              {data.text ? (
                <SourceText
                  text={data.text}
                  startOffset={data.startOffset ?? 0}
                  chunk={chunk?.page && page !== chunk.page ? undefined : chunk}
                />
              ) : (
                '本页没有可提取的文字'
              )}
            </pre>
          )}
        </div>
      )}
      <PageControls label="预览页码" page={page} pages={pages} go={go} />
    </>
  )
}

function Back({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <Button className="self-start -ml-2 text-muted-foreground" size="sm" variant="ghost" onClick={onClick}>
      <ArrowLeft />
      {children}
    </Button>
  )
}

type ListProps = ViewerProps & { baseId: string; chunkId?: string }

export function ChunkList({ baseId, versionId, chunkId, onClose }: ListProps) {
  const [target, setTarget] = useState<number | string>(chunkId ?? 1)
  const [source, setSource] = useState<ListedChunk>()
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col p-6 data-nested-dialog-open:invisible">
        {chunkId && <Back onClick={onClose}>返回检索测试</Back>}
        <ChunkPage
          key={target}
          baseId={baseId}
          versionId={versionId}
          target={target}
          chunkId={chunkId}
          go={setTarget}
          locate={setSource}
        />
      </DialogContent>
      {source && <Preview versionId={versionId} chunk={source} onClose={() => setSource(undefined)} />}
    </Dialog>
  )
}

function ChunkPage({
  baseId,
  versionId,
  target,
  chunkId,
  go,
  locate
}: Omit<ListProps, 'onClose'> & {
  target: string | number
  go: (page: number) => void
  locate: (chunk: ListedChunk) => void
}) {
  const load = useCallback(() => listKnowledgeChunks(baseId, versionId, target), [baseId, versionId, target])
  const { data, error, refresh } = useResource(load)
  if (!data)
    return (
      <>
        <DialogTitle>全部分片</DialogTitle>
        <ResourceStatus error={error} refresh={refresh} />
      </>
    )
  return (
    <>
      <DialogHeader className="gap-1 pr-8">
        <DialogTitle className="truncate">{data.name}</DialogTitle>
        <DialogDescription>全部分片 · 共 {data.totalChunks} 片</DialogDescription>
      </DialogHeader>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <LockKeyhole className="size-3.5" />
        只读 · 原文顺序
        {data.items.some((item) => item.overlap > 0) && (
          <>
            <span className="ml-auto size-3 rounded-sm bg-gold/25" />
            与上一片重叠的文字
          </>
        )}
      </div>
      <ol aria-label="全部分片" className="min-h-0 divide-y overflow-y-auto border-y">
        {data.items.map((item) => {
          const overlap = item.text.slice(0, item.overlap)
          const active = chunkId === item.id
          return (
            <li
              key={item.id}
              ref={active ? scrollToMatch : undefined}
              aria-current={active || undefined}
              className="flex gap-4 px-3 py-4 aria-current:bg-gold/5 aria-current:shadow-[inset_3px_0_var(--gold)]"
            >
              <span className="pt-1 font-mono text-xs text-muted-foreground">
                {String(item.ordinal + 1).padStart(2, '0')}
              </span>
              <div className="min-w-0 flex-1">
                <div className="mb-2 flex items-center gap-3">
                  <span className="text-sm font-medium wrap-anywhere">{documentLocation(item) || '正文'}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {Array.from(item.text).length} 字{overlap && ` · 重叠 ${Array.from(overlap).length} 字`}
                  </span>
                  <button
                    className="ml-auto flex shrink-0 items-center gap-1 text-xs text-gold hover:underline"
                    type="button"
                    onClick={() => locate(item)}
                  >
                    定位原文
                    <ArrowUpRight className="size-3.5" />
                  </button>
                </div>
                <p className="leading-6 wrap-anywhere whitespace-pre-wrap">
                  {overlap && <mark className="bg-gold/25 text-inherit">{overlap}</mark>}
                  {item.text.slice(item.overlap)}
                </p>
              </div>
            </li>
          )
        })}
      </ol>
      <PageControls page={data.page} pages={data.pages} label="分片页码" go={go} />
    </>
  )
}
