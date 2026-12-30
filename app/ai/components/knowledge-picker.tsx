import { useState } from 'react'
import Link from 'next/link'
import { BookOpenText, Check, LibraryBig } from 'lucide-react'
import { listKnowledgeBases } from '@/app/ai/knowledge/actions'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { PromptInputButton } from '@/components/ai-elements/prompt-input'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'
import { chooseBase } from '../context/chat-state'
import { ResourceStatus, useResource } from '@/app/ai/components/resource'

export interface ScopeControl {
  scope: KnowledgeScope
  onChangeScope: (scope: KnowledgeScope) => void
  disabled?: boolean
}

export function KnowledgePicker({ scope, onChangeScope, disabled }: ScopeControl) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <PromptInputButton
        disabled={disabled}
        aria-label="选择知识库"
        aria-pressed={!!scope.baseId}
        className="h-9 font-normal aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-gold has-[>svg]:px-2"
        onClick={() => setOpen(true)}
      >
        <BookOpenText className="size-4" />
        知识库
      </PromptInputButton>
      {open && <PickerDialog scope={scope} onChangeScope={onChangeScope} onClose={() => setOpen(false)} />}
    </>
  )
}

function PickerDialog({ scope, onChangeScope, onClose }: ScopeControl & { onClose: () => void }) {
  const { data, error, refresh } = useResource(listKnowledgeBases)
  const [baseId, setBaseId] = useState(scope.baseId)
  const selected = data?.find((base) => base.id === baseId)

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>选择知识库</DialogTitle>
          <DialogDescription>选择一个知识库供 AI 按需检索，再次点击可取消选择。</DialogDescription>
        </DialogHeader>
        {!data ? (
          <ResourceStatus error={error} refresh={refresh} />
        ) : !data.length ? (
          <p className="py-5 text-center text-muted-foreground">还没有知识库，先去添加资料吧。</p>
        ) : (
          <div className="max-h-[50vh] space-y-1 overflow-y-auto">
            {data.map(({ id, name, readyCount, documentCount }) => {
              const checked = baseId === id
              return (
                <button
                  type="button"
                  key={id}
                  aria-pressed={checked}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-secondary aria-pressed:bg-accent aria-pressed:text-gold"
                  onClick={() => setBaseId(checked ? null : id)}
                >
                  <BookOpenText className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  <span className="text-xs text-muted-foreground">
                    {readyCount} / {documentCount} 可用
                  </span>
                  <span className="size-4">{checked && <Check className="size-4" />}</span>
                </button>
              )
            })}
          </div>
        )}
        <DialogFooter className="items-center">
          <Link
            href="/ai/knowledge"
            className="mr-auto flex items-center gap-1.5 text-gold hover:underline"
            onClick={onClose}
          >
            <LibraryBig className="size-4" />
            管理知识库
          </Link>
          <Button type="button" variant="ghost" onClick={() => setBaseId(null)}>
            清空
          </Button>
          <Button
            type="button"
            disabled={!data}
            onClick={() => {
              onChangeScope(chooseBase(scope, selected ?? null))
              onClose()
            }}
          >
            {selected ? '确认选择' : '不使用知识库'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
