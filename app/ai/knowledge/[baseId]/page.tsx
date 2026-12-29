'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { useParams } from 'next/navigation'
import dayjs from 'dayjs'
import { FileText, Plus, Search, Trash2 } from 'lucide-react'
import { RetrievalTest } from '../retrieval-report'
import { toast } from 'sonner'
import { deleteKnowledgeDocument, getKnowledgeBase } from '@/app/ai/knowledge/actions'
import { Preview, ChunkList } from '../document-viewer'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import type { KnowledgeDocument, VersionProgress } from '@/app/ai/knowledge/types'
import { KnowledgeFrame } from '../frame'
import { ResourceStatus, useResource } from '@/app/ai/components/resource'
import {
  currentProgress,
  onImportChange,
  resumeImport,
  retryCloudImport,
  startImport,
  useImportTasks
} from '@/app/ai/knowledge/import/import-session'
import { nanoid } from 'nanoid'
import { cloudSourceLabels } from '../import/pdf'
import { documentProgress } from './document-progress'
import { ImportDialog } from './import-dialog'

export default function KnowledgeBasePage() {
  const { baseId } = useParams<{ baseId: string }>()
  return <Library key={baseId} baseId={baseId} />
}

// 刷新后本地页已释放。重新读取用户选择的原件，由服务端核对摘要和页码。
function RetryWithFile({
  doc,
  baseName,
  retry
}: {
  doc: KnowledgeDocument
  baseName: string
  retry: NonNullable<VersionProgress['retryCloud']>
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        hidden
        type="file"
        accept={retry.name.slice(retry.name.lastIndexOf('.'))}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file || !doc.pending) return
          if (file.name !== retry.name) return toast.error(`请选择原文件「${retry.name}」`)
          startImport(
            {
              file,
              mode: retry.mode,
              cloudSource: retry.source,
              target: {
                baseId: doc.baseId,
                name: file.name,
                documentId: doc.id,
                requestId: nanoid(),
                retryVersionId: doc.pending.id
              }
            },
            baseName
          )
        }}
      />
      <Button
        variant="outline"
        title={`重新选择「${retry.name}」，沿用${cloudSourceLabels[retry.source]}额度`}
        onClick={() => input.current?.click()}
      >
        重试
      </Button>
    </>
  )
}

function Library({ baseId }: { baseId: string }) {
  const getDetail = useCallback(() => getKnowledgeBase(baseId), [baseId])
  const { data, error, refresh } = useResource(getDetail)
  const [progress, setProgress] = useState(currentProgress)
  const tasks = useImportTasks((state) => state.tasks)
  const [refreshing, startRefresh] = useTransition()
  useEffect(
    () =>
      onImportChange((id, batch) => {
        if (id !== baseId) return
        setProgress(currentProgress())
        // 原件与分片确认后、Worker 结束时，同步服务端保留的版本。
        if (!batch) startRefresh(refresh)
      }),
    [refresh, baseId]
  )
  const [importing, setImporting] = useState<KnowledgeDocument | 'new'>()
  const [preview, setPreview] = useState<string>()
  const [chunks, setChunks] = useState<string>()
  const [testing, setTesting] = useState(false)
  const [deleting, setDeleting] = useState<KnowledgeDocument>()
  const [busy, setBusy] = useState(false)
  async function remove() {
    if (!deleting || busy) return
    setBusy(true)
    try {
      const res = await deleteKnowledgeDocument({
        id: deleting.id,
        name: deleting.name,
        activeVersionId: deleting.active?.id ?? null,
        pendingVersionId: deleting.pending?.id ?? null
      })
      if (res.code === 409 || res.code === 404) {
        setDeleting(undefined)
        await refresh()
      }
      if (res.code !== 0) throw new Error(res.msg)
      setDeleting(undefined)
      await refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <KnowledgeFrame detail base={data?.base}>
      {!data ? (
        <ResourceStatus error={error} refresh={refresh} />
      ) : (
        <>
          <div className="flex items-center gap-3 border-b pb-4">
            <h2 className="text-lg">文档</h2>
            <p className="mr-auto text-sm text-muted-foreground">
              {data.base.readyCount} / {data.base.documentCount} 份可用
            </p>
            <Button variant="outline" disabled={!data.base.readyCount} onClick={() => setTesting(true)}>
              <Search />
              检索测试
            </Button>
            <Button onClick={() => setImporting('new')}>
              <Plus />
              导入文档
            </Button>
          </div>
          {!data.documents.length && (
            <div className="grid justify-items-center gap-3 py-20">
              <FileText className="size-10 text-gold" strokeWidth={1.25} />
              <h2 className="text-xl">这里还没有资料</h2>
              <p className="text-sm text-muted-foreground">导入文档后，等它显示可用就能开始提问。</p>
            </div>
          )}
          <ul className="divide-y">
            {data.documents.map((doc) => {
              const live = doc.pending && progress.get(doc.pending.id)
              const version = doc.pending && live ? { ...doc.pending, ...live } : doc.pending
              const cloudTask =
                version && tasks.find((task) => task.baseId === baseId && task.cloudVersionId === version.id)
              const running = !!live || (!!cloudTask && !cloudTask.endedAt)
              const retry = !running && !version?.resume && (cloudTask?.retryCloud || version?.retryCloud)
              const status = version && documentProgress(version, { live: !!live, refreshing, cloudTask })
              const failed = !running && (version?.status === 'failed' || !!cloudTask?.error)
              const resume = version?.resume
              return (
                <li key={doc.id} className="flex items-center gap-4 py-5">
                  <FileText className="size-6 shrink-0 text-gold" strokeWidth={1.5} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium" title={doc.name}>
                      {doc.name}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                      {doc.active && <span className="text-success">版本 {doc.active.version} 可用</span>}
                      {doc.active && <span>{doc.active.totalChunks} 个分片</span>}
                      <time dateTime={doc.updatedAt}>{dayjs(doc.updatedAt).format('YYYY-MM-DD HH:mm')}</time>
                    </div>
                    {version && (
                      <div
                        role="status"
                        className={`mt-2 text-sm wrap-anywhere ${failed ? 'text-destructive' : 'text-gold'}`}
                      >
                        {doc.active && failed && '更新失败，仍在使用上一版。'}
                        {live?.retry && '等待重试 · '}
                        {status?.text}
                        {live && !failed && version.totalChunks > 0 && (
                          <progress
                            aria-label="处理进度"
                            className="ml-3 h-1 w-28 align-middle accent-gold"
                            max={version.totalChunks}
                            value={version.completedChunks}
                          />
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {doc.active && (
                      <>
                        <Button variant="ghost" onClick={() => setPreview(doc.active!.id)}>
                          预览
                        </Button>
                        <Button variant="ghost" onClick={() => setChunks(doc.active!.id)}>
                          分片
                        </Button>
                      </>
                    )}
                    {version && resume && status?.inactive && (
                      <Button
                        variant="outline"
                        onClick={() =>
                          resumeImport(
                            { name: resume.name, baseId, baseName: data.base.name },
                            {
                              id: version.id,
                              documentId: doc.id,
                              completedChunks: version.completedChunks,
                              totalChunks: version.totalChunks
                            },
                            resume.pages
                          )
                        }
                      >
                        继续导入
                      </Button>
                    )}
                    {retry && cloudTask?.retryCloud && (
                      <Button variant="outline" onClick={() => retryCloudImport(cloudTask)}>
                        重试
                      </Button>
                    )}
                    {retry && !cloudTask?.retryCloud && version?.retryCloud && (
                      <RetryWithFile doc={doc} baseName={data.base.name} retry={version.retryCloud} />
                    )}
                    {!running &&
                      (!version || status?.inactive || failed || version.status === 'uploading') &&
                      (!retry || version?.canReplace) && (
                        <Button
                          variant="ghost"
                          disabled={version?.canReplace === false && !status?.inactive}
                          onClick={() => setImporting(doc)}
                        >
                          {doc.active || resume ? '替换' : '重新上传'}
                        </Button>
                      )}
                    <Button
                      variant="ghost"
                      className="text-muted-foreground hover:text-destructive"
                      size="icon"
                      aria-label={`删除 ${doc.name}`}
                      onClick={() => setDeleting(doc)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
          {importing && (
            <ImportDialog
              baseId={baseId}
              baseName={data.base.name}
              documents={data.documents}
              pdfCloud={data.pdfCloud}
              target={importing === 'new' ? undefined : importing}
              onClose={() => setImporting(undefined)}
            />
          )}
          {chunks && <ChunkList baseId={baseId} versionId={chunks} onClose={() => setChunks(undefined)} />}
          {preview && <Preview versionId={preview} onClose={() => setPreview(undefined)} />}
          {testing && <RetrievalTest baseId={baseId} onClose={() => setTesting(false)} />}
          {deleting && (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open && !busy) setDeleting(undefined)
              }}
            >
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>删除文档</DialogTitle>
                  <DialogDescription className="wrap-anywhere">
                    删除「{deleting.name}」的所有版本后，历史对话将保留文字，但无法再查看这份文档的引用。
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button variant="secondary" onClick={() => setDeleting(undefined)} disabled={busy}>
                    取消
                  </Button>
                  <Button variant="destructive" onClick={remove} disabled={busy}>
                    确认删除
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
        </>
      )}
    </KnowledgeFrame>
  )
}
