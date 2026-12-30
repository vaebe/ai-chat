'use client'

import { GlobeIcon, X } from 'lucide-react'
import { toast } from 'sonner'
import type { ChatStatus } from 'ai'
import {
  PromptInput,
  PromptInputActionAddAttachments,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuTrigger,
  PromptInputAttachment,
  PromptInputAttachments,
  PromptInputBody,
  PromptInputButton,
  PromptInputFooter,
  type PromptInputMessage,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInputAttachments
} from '@/components/ai-elements/prompt-input'
import { Button } from '@/components/ui/button'
import type { ChatDraft } from '@/app/ai/conversation'
import { attachmentAccept, attachmentHint, draftError, maxAttachments } from '@/app/ai/message-parts'
import { prepareChatFile } from '@/app/ai/components/chat-image'
import { useConversationStore } from '@/app/ai/store/conversation-store'
import { selectReasoningEffort, useInputStore } from '@/app/ai/store/input-store'
import { chooseBase, restoreDraft } from '@/app/ai/context/chat-state'
import { ModelSelectorDropdown } from './model-selector-dropdown'
import { ReasoningEffortMenu } from './reasoning-effort-menu'
import { KnowledgePicker, type ScopeControl } from './knowledge-picker'

interface MessageComposerProps extends ScopeControl {
  draftId: string
  onSubmit: (message: ChatDraft) => Promise<void>
  status: ChatStatus
  onStop?: () => void
  compact?: boolean
  className?: string
}

function MessageSubmit({
  status,
  onStop,
  disabled,
  draftId,
  scope
}: Pick<MessageComposerProps, 'status' | 'onStop' | 'disabled' | 'draftId' | 'scope'>) {
  const inputText = useInputStore((state) => state.drafts[draftId] ?? '')
  const { files, preparing, submitting } = usePromptInputAttachments()
  const stoppingAllowed = !!onStop && (status === 'streaming' || status === 'submitted')
  const blocked = disabled || preparing || submitting || scope.needsReselection || (!!scope.baseId && !!files.length)
  return (
    <PromptInputSubmit
      className="ml-1 rounded-full"
      status={stoppingAllowed ? 'streaming' : status === 'error' ? 'ready' : status}
      type={stoppingAllowed ? 'button' : 'submit'}
      disabled={!stoppingAllowed && (blocked || (!inputText.trim() && !files.length))}
      onClick={stoppingAllowed ? onStop : undefined}
    />
  )
}

function AttachmentStatus() {
  const { files, preparing } = usePromptInputAttachments()
  if (!files.length && !preparing) return null
  return (
    <p role="status" className="flex w-full items-center gap-2 px-5 pt-3 text-xs text-muted-foreground">
      已选附件 {files.length} / {maxAttachments}
      {preparing && <span>正在处理文件…</span>}
    </p>
  )
}

function FailedDraft({ id, disabled, usingKnowledge }: { id: string; disabled: boolean; usingKnowledge: boolean }) {
  const entry = useConversationStore((state) => state.failedDrafts[id]?.[0])
  const dismiss = useConversationStore((state) => state.dismissFailedDraft)
  const { files, add, preparing, submitting } = usePromptInputAttachments()
  if (!entry) return null
  const { turnId, draft } = entry
  const blocked =
    disabled ||
    submitting ||
    preparing ||
    (draft.files.length > 0 && usingKnowledge) ||
    files.length + draft.files.length > maxAttachments
  function restore() {
    const input = useInputStore.getState()
    const next = restoreDraft(draft.text, input.drafts[id])
    if (next.length > (usingKnowledge ? 1800 : 100000)) {
      toast.error('合并后超过字数限制，请先处理当前输入')
      return
    }
    input.setInputText(id, next)
    if (draft.files.length) add(draft.files.map((part) => part.localFile))
    dismiss(id, turnId)
  }
  return (
    <div role="status" className="order-first flex w-full items-center gap-2 px-5 pt-3 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">
        上次发送失败 · {draft.text || draft.files[0]?.filename}（{draft.files.length} 个附件）
      </span>
      <Button type="button" size="xs" variant="outline" disabled={blocked} onClick={restore}>
        恢复草稿
      </Button>
      <Button type="button" size="xs" variant="ghost" onClick={() => dismiss(id, turnId)}>
        丢弃
      </Button>
    </div>
  )
}

function SelectedBase({ scope, onChangeScope, disabled }: ScopeControl) {
  if (!scope.baseId && !scope.needsReselection) return null
  function clear() {
    onChangeScope(chooseBase(scope, null))
  }
  return (
    <div className="order-first flex w-full items-center gap-2 px-5 pt-4 text-xs text-muted-foreground">
      {scope.needsReselection ? (
        <div role="alert" className="flex items-center gap-2 text-destructive">
          所选知识库不可用，请重新选择或清空。
          <Button size="xs" variant="outline" type="button" disabled={disabled} onClick={clear}>
            清空选库
          </Button>
        </div>
      ) : (
        <>
          <button
            type="button"
            disabled={disabled}
            className="inline-flex min-w-0 items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-gold hover:bg-gold/15"
            aria-label={`移除 ${scope.baseName}`}
            onClick={clear}
          >
            <span className="max-w-44 truncate">{scope.baseName}</span>
            <X className="size-3" />
          </button>
          <span>AI 可按需检索这个知识库。</span>
        </>
      )}
    </div>
  )
}

export function MessageComposer({
  draftId,
  scope,
  onChangeScope,
  onSubmit,
  status,
  onStop,
  disabled,
  compact,
  className
}: MessageComposerProps) {
  const inputText = useInputStore((state) => state.drafts[draftId] ?? '')
  const setInputText = useInputStore((state) => state.setInputText)
  const model = useInputStore((state) => state.selectedModel)
  const reasoningEffort = useInputStore(selectReasoningEffort)
  const webSearchEnabled = useInputStore((state) => state.webSearchEnabled)
  const setWebSearchEnabled = useInputStore((state) => state.setWebSearchEnabled)

  const active = status === 'submitted' || status === 'streaming'
  const locked = disabled || active
  const usingKnowledge = !!scope.baseId || scope.needsReselection
  const blocked = scope.needsReselection
  const tooLong = usingKnowledge && inputText.length > 1800
  async function submit(message: PromptInputMessage) {
    if (locked || tooLong || blocked || (usingKnowledge && message.files.length)) throw new Error('当前无法发送')
    if (!message.text.trim() && !message.files.length) return
    const issue = draftError(message)
    if (issue) {
      toast.error(issue)
      throw new Error(issue)
    }
    await onSubmit({ ...message, model, reasoningEffort, webSearchEnabled })
  }

  return (
    <PromptInput
      onSubmit={submit}
      submitDisabled={locked || blocked || tooLong}
      attachmentsDisabled={usingKnowledge || locked}
      accept={attachmentAccept}
      maxFiles={maxAttachments}
      prepareFile={prepareChatFile}
      onError={({ message }) => toast.error(message)}
      className={className}
      globalDrop
      multiple
    >
      <PromptInputBody>
        <FailedDraft id={draftId} disabled={!!locked} usingKnowledge={usingKnowledge} />
        <SelectedBase scope={scope} disabled={locked} onChangeScope={onChangeScope} />
        {tooLong && (
          <p role="alert" className="order-first w-full px-5 pt-2 text-xs text-destructive">
            当前 {inputText.length} 字，请缩短到 1,800 字以内。
          </p>
        )}
        <AttachmentStatus />
        <PromptInputAttachments className="pt-2">
          {(attachment) => <PromptInputAttachment data={attachment} />}
        </PromptInputAttachments>
        <PromptInputTextarea
          aria-label="输入消息"
          className={compact ? 'min-h-14' : 'min-h-18'}
          onChange={(event) => setInputText(draftId, event.target.value, scope)}
          value={inputText}
          placeholder="询问任何问题？"
          disabled={disabled}
        />
      </PromptInputBody>
      <PromptInputFooter className="flex-wrap">
        <PromptInputTools className="shrink-0 gap-1">
          <PromptInputActionMenu>
            <PromptInputActionMenuTrigger
              aria-label="添加附件"
              className="size-9"
              disabled={locked || usingKnowledge}
            />
            <PromptInputActionMenuContent className="w-max max-w-sm">
              <PromptInputActionAddAttachments label="添加文件" />
              <p className="mt-1 border-t px-2 pt-2 pb-1 text-xs leading-5 whitespace-pre-line text-muted-foreground">
                {attachmentHint}
                <br />
                超限静态图片会在本地自动压缩
              </p>
            </PromptInputActionMenuContent>
          </PromptInputActionMenu>

          <PromptInputButton
            aria-label="联网搜索"
            aria-pressed={webSearchEnabled}
            disabled={locked}
            className="h-9 font-normal aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-gold has-[>svg]:px-2"
            onClick={() => setWebSearchEnabled(!webSearchEnabled)}
          >
            <GlobeIcon className="size-4" />
            <span>搜索</span>
          </PromptInputButton>
          <KnowledgePicker scope={scope} disabled={locked} onChangeScope={onChangeScope} />
        </PromptInputTools>

        <PromptInputTools className="ml-auto gap-3">
          <ModelSelectorDropdown />
          <ReasoningEffortMenu />
          <MessageSubmit
            draftId={draftId}
            disabled={disabled || tooLong}
            scope={scope}
            status={status}
            onStop={onStop}
          />
        </PromptInputTools>
      </PromptInputFooter>
    </PromptInput>
  )
}
