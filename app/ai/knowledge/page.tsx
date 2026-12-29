'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { BookOpenText, LibraryBig, PenLine, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import dayjs from 'dayjs'
import {
  createKnowledgeBase,
  deleteKnowledgeBase,
  listKnowledgeBases,
  updateKnowledgeBase
} from '@/app/ai/knowledge/actions'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { KnowledgeBase } from '@/app/ai/knowledge/types'
import { onImportChange } from './import/import-session'
import { KnowledgeFrame } from './frame'
import { ResourceStatus, useResource } from '@/app/ai/components/resource'

type BaseAction = { type: 'create' } | { type: 'edit' | 'delete'; base: KnowledgeBase }

export default function KnowledgePage() {
  const { data: bases, error, refresh } = useResource(listKnowledgeBases)
  const [action, setAction] = useState<BaseAction>()
  useEffect(
    () =>
      onImportChange((_, progress) => {
        if (!progress) void refresh()
      }),
    [refresh]
  )

  return (
    <KnowledgeFrame onCreate={bases ? () => setAction({ type: 'create' }) : undefined}>
      {!bases ? (
        <ResourceStatus error={error} refresh={refresh} />
      ) : !bases.length ? (
        <section className="flex flex-col items-center rounded-2xl border border-dashed border-gold/30 bg-card/60 py-20">
          <LibraryBig className="mb-5 size-12 text-gold" strokeWidth={1.25} />
          <h2 className="text-xl">创建你的第一个知识库</h2>
          <p className="mt-2 text-sm text-muted-foreground">试着把课程笔记或项目手册放在一起，提问时选中这个库。</p>
        </section>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))] gap-4">
          {bases.map((base) => (
            <li
              key={base.id}
              className="group relative flex flex-col rounded-xl border bg-card p-5 shadow-soft transition-colors hover:border-gold/40"
            >
              <div className="flex items-center gap-2">
                <BookOpenText className="mr-auto size-6 text-gold" strokeWidth={1.5} />
                <Button
                  className="relative z-10 text-muted-foreground"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`编辑 ${base.name}`}
                  onClick={() => setAction({ type: 'edit', base })}
                >
                  <PenLine />
                </Button>
                <Button
                  className="relative z-10 text-muted-foreground hover:text-destructive"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`删除 ${base.name}`}
                  onClick={() => setAction({ type: 'delete', base })}
                >
                  <Trash2 />
                </Button>
              </div>
              <h2 className="mt-4 truncate text-xl group-hover:text-gold">
                <Link
                  className="after:absolute after:inset-0 after:rounded-xl"
                  href={`/ai/knowledge/${encodeURIComponent(base.id)}`}
                >
                  {base.name}
                </Link>
              </h2>
              <p className="mt-2 mb-5 line-clamp-2 text-sm wrap-anywhere text-muted-foreground">{base.description}</p>
              <div className="mt-auto flex items-center justify-between gap-2 border-t pt-3 text-xs text-secondary-foreground">
                <span>
                  {base.documentCount} 份文档 · {base.readyCount} 份可用
                </span>
                <time dateTime={base.updatedAt}>更新于 {dayjs(base.updatedAt).format('YYYY-MM-DD HH:mm')}</time>
              </div>
            </li>
          ))}
        </ul>
      )}
      {action && <BaseDialog action={action} onClose={() => setAction(undefined)} onSaved={refresh} />}
    </KnowledgeFrame>
  )
}

function BaseDialog({
  action,
  onClose,
  onSaved
}: {
  action: BaseAction
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const base = action.type === 'create' ? undefined : action.base
  const removing = action.type === 'delete'
  const [name, setName] = useState(base?.name ?? '')
  const [description, setDescription] = useState(base?.description ?? '')
  const [busy, setBusy] = useState(false)

  async function submit() {
    if (busy || (!removing && !name.trim())) return
    setBusy(true)
    try {
      const payload = { name: name.trim(), description: description.trim() }
      const response =
        action.type === 'delete'
          ? await deleteKnowledgeBase(action.base)
          : action.type === 'edit'
            ? await updateKnowledgeBase({ id: action.base.id, ...payload })
            : await createKnowledgeBase(payload)
      if (removing && (response.code === 409 || response.code === 404)) {
        toast.error(response.msg)
        await onSaved()
        onClose()
        return
      }
      if (response.code !== 0) throw new Error(response.msg)
      void onSaved()
      onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{removing ? '删除知识库' : base ? '编辑知识库' : '新建知识库'}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {action.type === 'delete'
              ? `「${action.base.name}」中的 ${action.base.documentCount} 份文档将被删除。${action.base.conversationCount} 个关联对话的文字保留，原引用失效，继续提问时需重新选库。`
              : '选择容易辨认的名称，方便在聊天时找到它。'}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          className="space-y-4"
        >
          {!removing && (
            <>
              <label className="grid gap-2">
                名称
                <Input
                  autoFocus
                  maxLength={80}
                  placeholder="例如，项目开发手册"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  required
                />
              </label>
              <label className="grid gap-2">
                说明（选填）
                <Textarea
                  rows={3}
                  maxLength={500}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </label>
            </>
          )}
          <DialogFooter>
            <Button variant="secondary" type="button" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              variant={removing ? 'destructive' : 'default'}
              disabled={busy || (!removing && !name.trim())}
            >
              {busy ? '处理中…' : removing ? '确认删除' : base ? '保存' : '创建'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
