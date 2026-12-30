import { useRef, useState } from 'react'
import { Ellipsis, PenLine, Trash2 } from 'lucide-react'
import type { ConversationListItem } from '@/app/ai/conversation'
import { useOperations } from './use-operations'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

interface ConversationOperationsProps {
  conversation: ConversationListItem
  className?: string
}

export function ConversationOperations({ className, conversation }: ConversationOperationsProps) {
  const { removeConversation, updateConversation } = useOperations()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [editing, setEditing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const [invalid, setInvalid] = useState(false)
  const [saving, setSaving] = useState(false)

  async function handleSave() {
    if (saving) return
    const name = inputRef.current?.value.trim()
    if (!name) {
      setInvalid(true)
      inputRef.current?.focus()
      return
    }
    if (name !== conversation.name) {
      setSaving(true)
      const saved = await updateConversation(conversation.id, name)
      setSaving(false)
      if (!saved) return
    }
    setEditing(false)
  }

  const [confirming, setConfirming] = useState(false)
  const [removing, setRemoving] = useState(false)

  async function handleRemove() {
    setRemoving(true)
    await removeConversation(conversation)
    setRemoving(false)
    setConfirming(false)
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={triggerRef}
          aria-label={`对话操作：${conversation.name}`}
          render={
            <Button
              variant="ghost"
              size="icon"
              className={cn('text-secondary-foreground hover:text-gold data-popup-open:text-gold', className)}
            />
          }
        >
          <Ellipsis />
        </DropdownMenuTrigger>

        <DropdownMenuContent align="end" className="w-36">
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={() => {
                setInvalid(false)
                setEditing(true)
              }}
            >
              <PenLine className="text-gold" />
              重命名
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => setConfirming(true)}>
              <Trash2 />
              删除
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={editing} onOpenChange={saving ? undefined : setEditing}>
        <DialogContent className="max-w-100" initialFocus={inputRef} finalFocus={triggerRef} showCloseButton={!saving}>
          <DialogHeader>
            <DialogTitle>编辑对话名称</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Input
              ref={inputRef}
              aria-label="对话名称"
              aria-invalid={invalid}
              defaultValue={conversation.name}
              readOnly={saving}
              onChange={() => setInvalid(false)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) void handleSave()
              }}
            />
            <DialogDescription
              role={invalid ? 'alert' : undefined}
              className={invalid ? 'text-destructive' : 'sr-only'}
            >
              {invalid ? '对话标题不能为空！' : '请输入新的对话名称'}
            </DialogDescription>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={saving} onClick={() => setEditing(false)}>
              取消
            </Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? '保存中…' : '确认'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent className="max-w-100" finalFocus={triggerRef}>
          <DialogHeader>
            <DialogTitle>删除聊天</DialogTitle>
            <DialogDescription className="wrap-anywhere">
              这会删除「{conversation.name}」。知识库资料将保留。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>
              取消
            </Button>
            <Button onClick={handleRemove} disabled={removing}>
              {removing ? '删除中…' : '确认'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
