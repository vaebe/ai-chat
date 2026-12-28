import { useCallback, useEffect, useRef, useState } from 'react'
import { Chat, useChat } from '@ai-sdk/react'
import type { UIMessage } from 'ai'
import { nanoid } from 'nanoid'
import { toast } from 'sonner'
import { generateAiConversationTitle, getAiMessages } from '@/app/ai/server/conversations'
import { cancelTurn, getTurnStatus, updateConversationKnowledge } from '@/app/ai/server/actions'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'
import { DEFAULT_CONVERSATION_NAME, type ChatDraft } from '@/app/ai/conversation'
import { useConversationStore } from '../store/conversation-store'
import { useInputStore } from '../store/input-store'
import { latestRequest } from './latest-request'
import { createChatTransport } from '../context/transport'
import {
  cancelResult,
  waitingTurn,
  watchRecordedTurn,
  type KnowledgeStage,
  isScopeConflict,
  prepareTurn,
  replayMessages,
  interruptedTurn,
  restoreDraft,
  type ChatMetadata
} from '../context/chat-state'

async function generateTitle(id: string) {
  try {
    const res = await generateAiConversationTitle(id)
    if (res.code === 0 && res.data?.name) {
      useConversationStore.getState().renameConversation(id, res.data.name, DEFAULT_CONVERSATION_NAME)
    }
  } catch {
    toast.error('自动生成标题失败')
  }
}

function createChat(conversationId: string, onStage: (stage?: KnowledgeStage) => void) {
  return new Chat<UIMessage>({
    id: conversationId,
    transport: createChatTransport(undefined, (active) => onStage(active ? 'uploading' : undefined)),
    onData(part) {
      if (part.type === 'data-knowledge') onStage((part.data as { stage: KnowledgeStage }).stage)
    },
    onFinish() {
      onStage()
    }
  })
}

export function useMessageOperations(id: string) {
  const [stage, setStage] = useState<KnowledgeStage>()
  const [chat] = useState(() => createChat(id, setStage))
  const { messages, status, setMessages } = useChat({ chat })
  const [scope, setScope] = useState<KnowledgeScope>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  const [saving, setSaving] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [requests] = useState(latestRequest)
  const activeTurn = useRef<string | null>(null)
  const stopping = useRef<ReturnType<typeof cancelTurn> | null>(null)
  const [initialFiles, setInitialFiles] = useState<ChatDraft['files']>()

  const reload = useCallback(async () => {
    const current = requests.start()
    setLoading(true)
    setError('')
    try {
      const { code, data, msg } = await getAiMessages(id)
      if (!current()) return
      if (code === 404) {
        setUnavailable(true)
        return
      }
      if (code !== 0 || !data) throw new Error(msg || '获取对话失败')
      const { messages, ...conversation } = data
      setMessages(replayMessages(messages))
      useConversationStore.getState().setCurrentConversation(conversation)
      setScope(conversation)
    } catch (error) {
      if (current()) setError(error instanceof Error ? error.message : '获取对话失败')
    } finally {
      if (current()) setLoading(false)
    }
  }, [setMessages, id, requests])

  const { turnId: recovering, deadline } = waitingTurn(messages) ?? {}
  useEffect(() => {
    if (!recovering || deadline === undefined || loading || error || unavailable || cancelling) return
    return watchRecordedTurn(
      deadline,
      () => getTurnStatus({ id, turnId: recovering }),
      (result) => {
        if (result === 'reload') {
          void reload()
          return
        }
        setMessages((previous) =>
          previous.map((message) =>
            message.id === recovering
              ? { ...message, metadata: { ...(message.metadata as ChatMetadata), turnStatus: result } }
              : message
          )
        )
      }
    )
  }, [id, recovering, deadline, loading, error, unavailable, cancelling, reload, setMessages])

  const send = useCallback(
    async (draft: ChatDraft, range: KnowledgeScope, first = false) => {
      if (activeTurn.current) throw new Error('请等待本轮回答结束')
      const input = useInputStore.getState()
      const { accountId, keepFailedDraft } = useConversationStore.getState()
      const { parts, body } = prepareTurn(draft, range, draft.webSearchEnabled)
      const turnId = nanoid()
      activeTurn.current = turnId
      const current = requests.start()
      input.setInputText(id, '')
      try {
        await chat.sendMessage({ id: turnId, role: 'user', parts }, { body })
        if (chat.error) throw chat.error
        const info = chat.lastMessage?.metadata as ChatMetadata | undefined
        if (
          first &&
          chat.lastMessage?.role === 'assistant' &&
          !['cancelled', 'failed', 'partial'].includes(info?.answerStatus ?? '') &&
          activeTurn.current === turnId
        ) {
          void generateTitle(id)
        }
      } catch (error) {
        // 提前停止时 POST 的 409 可能先于取消确认返回，不将主动停止当成发送冲突。
        if (stopping.current) await stopping.current.catch(() => undefined)
        if (!current()) {
          if (accountId && activeTurn.current === turnId && chat.lastMessage?.id === turnId) {
            keepFailedDraft(accountId, id, turnId, draft)
          }
          return
        }
        if (activeTurn.current !== turnId) return
        // 冲突发生在建流前。保留原问题与正在输入的新草稿，等用户确认新范围后再发。
        const nextDraft = useInputStore.getState().drafts[id]
        if (chat.lastMessage?.id === turnId) {
          input.setInputText(id, restoreDraft(draft.text, nextDraft))
          if (first && draft.files.length) setInitialFiles(draft.files)
          setMessages((previous) => previous.filter((message) => message.id !== turnId))
        } else if (chat.lastMessage?.role === 'assistant') {
          setMessages((previous) => interruptedTurn(previous, turnId, 'failed'))
        }
        if (isScopeConflict(error)) {
          toast.warning(error instanceof Error ? error.message : '会话范围已更新，请确认后重发')
          await reload()
        } else {
          toast.error(error instanceof Error ? error.message : '发送消息失败，请重试')
        }
        throw error
      } finally {
        if (activeTurn.current === turnId) activeTurn.current = null
      }
    },
    [chat, id, reload, requests, setMessages]
  )

  useEffect(() => {
    // 仅目标页取走待发消息。开发环境重复挂载时，跳过已清理的那一次。
    const current = requests.start()
    queueMicrotask(() => {
      if (!current()) return
      const first = useConversationStore.getState().takeFirstMessage(id)
      if (!first) {
        void reload()
        return
      }
      setScope(first.scope)
      setLoading(false)
      void send(first.message, first.scope, true).catch(() => {})
    })
    return requests.invalidate
  }, [id, reload, send, requests])

  async function changeScope(next: KnowledgeScope) {
    if (!scope || loading || saving || recovering || activeTurn.current) return
    const current = requests.start()
    setSaving(true)
    try {
      const { code, msg, data } = await updateConversationKnowledge({
        id,
        knowledgeMode: next.knowledgeMode,
        baseIds: next.baseIds,
        expectedRevision: scope.scopeRevision
      })
      if (!current()) return
      if (code === 409) {
        toast.warning('会话范围已更新，请重新确认')
        await reload()
        return
      }
      if (code !== 0 || !data) throw new Error(msg || '选库失败，请重试')
      setScope(data)
    } catch (error) {
      if (current()) toast.error(error instanceof Error ? error.message : '选库失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  async function stop() {
    const turnId = activeTurn.current ?? recovering
    if (!turnId || cancelling || stopping.current) return
    const current = requests.capture()
    setCancelling(true)
    try {
      stopping.current = cancelTurn({ id, turnId })
      const res = await stopping.current
      if (!current()) return
      const result = cancelResult(res, !recovering && scope?.knowledgeMode === 'off')
      activeTurn.current = null
      await chat.stop()
      if (!current()) return
      if ((result === 'cancelled' || result === 'local') && !recovering) {
        setMessages((previous) => interruptedTurn(previous, turnId, result))
      } else {
        await reload()
      }
    } catch {
      if (current()) toast.error('未能确认停止状态，请重试')
    } finally {
      stopping.current = null
      setCancelling(false)
    }
  }

  return {
    messages,
    initialFiles,
    status: recovering ? ('submitted' as const) : status,
    stage,
    scope,
    loading,
    error,
    unavailable,
    saving,
    cancelling,
    reload,
    changeScope,
    stop,
    submit: async (draft: ChatDraft) => {
      if (!scope || loading || saving || error || cancelling || recovering) throw new Error('会话范围尚未就绪')
      await send(draft, scope)
    }
  }
}
