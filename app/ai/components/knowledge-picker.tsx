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
import { chooseBases } from '../context/chat-state'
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
        aria-pressed={scope.knowledgeMode !== 'off'}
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
  const [ids, setIds] = useState(scope.baseIds)
  const selected = (data ?? []).filter((base) => ids.includes(base.id))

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
          <DialogDescription>最多选择 3 个库。你可以在任意一轮调整提问范围。</DialogDescription>
        </DialogHeader>
        {!data ? (
          <ResourceStatus error={error} refresh={refresh} />
        ) : !data.length ? (
          <p className="py-5 text-center text-muted-foreground">还没有知识库，先去添加资料吧。</p>
        ) : (
          <div className="max-h-[50vh] space-y-1 overflow-y-auto">
            {data.map(({ id, name, readyCount, documentCount }) => {
              const checked = ids.includes(id)
              return (
                <button
                  type="button"
                  key={id}
                  role="checkbox"
                  aria-checked={checked}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-secondary disabled:opacity-50 aria-checked:bg-accent aria-checked:text-gold"
                  disabled={!checked && selected.length >= 3}
                  onClick={() => setIds(checked ? ids.filter((item) => item !== id) : [...ids, id])}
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
          <Button type="button" variant="ghost" onClick={() => setIds([])}>
            清空
          </Button>
          <Button
            type="button"
            disabled={!data}
            onClick={() => {
              onChangeScope(
                chooseBases(
                  scope,
                  selected.map(({ id, name }) => ({ id, name }))
                )
              )
              onClose()
            }}
          >
            {selected.length ? `确认选择（${selected.length}）` : '使用普通聊天'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
