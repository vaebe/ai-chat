'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Suspense, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { nanoid } from 'nanoid'
import { BookMark } from '@/components/brand'
import { useConversationStore } from '@/app/ai/store/conversation-store'
import { useInputStore } from '@/app/ai/store/input-store'
import { MessageComposer } from '@/app/ai/components/message-composer'
import { createAiConversation } from '@/app/ai/actions'
import { listKnowledgeBases } from '@/app/ai/knowledge/actions'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'
import { DEFAULT_CONVERSATION_NAME, type ChatDraft } from '@/app/ai/conversation'
import { chooseBases, ordinaryScope } from '@/app/ai/context/chat-state'
import { latestRequest } from '@/app/ai/hooks/latest-request'
import { ResourceStatus, useResource } from '@/app/ai/components/resource'

function NewConversation({ initialScope, draftId }: { initialScope: KnowledgeScope; draftId: string }) {
  const [scope, setScope] = useState(initialScope)
  const startConversation = useConversationStore((state) => state.startConversation)
  const setInputText = useInputStore((state) => state.setInputText)
  const router = useRouter()
  const [creating, setCreating] = useState(false)
  const [requests] = useState(latestRequest)
  useEffect(() => requests.invalidate, [requests])

  function changeScope(next: KnowledgeScope) {
    setScope(next)
    const text = useInputStore.getState().drafts[draftId]
    if (text) setInputText(draftId, text, next)
  }

  const handleSubmit = async (message: ChatDraft) => {
    if (creating || (!message.text.trim() && !message.files.length)) return
    const current = requests.start()
    setCreating(true)
    try {
      const { code, data, msg } = await createAiConversation({
        name: DEFAULT_CONVERSATION_NAME,
        uid: nanoid(),
        knowledgeMode: scope.knowledgeMode,
        baseIds: scope.baseIds
      })
      if (code !== 0 || !data) throw new Error(msg || '创建对话失败')
      if (data.userId !== useConversationStore.getState().accountId) return
      startConversation(data, message)
      if (!current()) {
        setCreating(false)
        return
      }
      setInputText(draftId, '')
      router.replace(`/ai/${data.id}`)
    } catch (error) {
      setCreating(false)
      if (!current()) return
      toast.error(error instanceof Error ? error.message : '创建对话失败，请重试')
      // PromptInput 在提交失败时保留附件，方便直接重试。
      throw error
    }
  }

  return (
    <MessageComposer
      draftId={draftId}
      status={creating ? 'submitted' : 'ready'}
      scope={scope}
      disabled={creating}
      onChangeScope={changeScope}
      onSubmit={handleSubmit}
      className="mx-auto w-[88%] max-w-[46rem]"
    />
  )
}

function PreselectedBase({ ids, draftId, saved }: { ids: string[]; draftId: string; saved?: KnowledgeScope }) {
  const { data, error, refresh } = useResource(listKnowledgeBases)
  if (!data) return <ResourceStatus error={error} refresh={refresh} />
  const bases = data.filter((base) => ids.includes(base.id)).map(({ id, name }) => ({ id, name }))
  if (!saved && !bases.length)
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        所选知识库不可用。
        <Link href="/ai/knowledge" className="text-gold underline">
          重新选择
        </Link>
      </p>
    )
  const scope = chooseBases(saved ?? ordinaryScope, bases)
  if (saved?.needsReselection || bases.length !== ids.length) scope.needsReselection = true
  return <NewConversation draftId={draftId} initialScope={scope} />
}

function DraftInput({ baseId }: { baseId: string }) {
  const draftId = 'new:' + baseId
  // 只在重新进入首页时恢复草稿范围。编辑时保持当前输入框和附件不卸载。
  const [saved] = useState(() => {
    const { drafts, draftScopes } = useInputStore.getState()
    return drafts[draftId] ? draftScopes[draftId] : undefined
  })
  const ids = saved?.baseIds ?? (baseId ? [baseId] : [])
  return ids.length ? (
    <PreselectedBase ids={ids} saved={saved} draftId={draftId} />
  ) : (
    <NewConversation draftId={draftId} initialScope={saved ?? ordinaryScope} />
  )
}

function HomeInput() {
  const baseId = useSearchParams().get('base') ?? ''
  return <DraftInput key={baseId} baseId={baseId} />
}

export default function AIChatPage() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex min-h-full animate-rise flex-col items-center justify-center pt-6 pb-16">
        <BookMark className="w-32 text-gold" />
        <h1 className="mt-5 mb-9 text-center text-3xl">有什么可以帮忙的？</h1>
        <Suspense>
          <HomeInput />
        </Suspense>
      </div>
    </div>
  )
}
