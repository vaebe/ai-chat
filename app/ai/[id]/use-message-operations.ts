import { useCallback, useEffect, useRef, useState } from 'react'
import { Chat, useChat } from '@ai-sdk/react'
import type { UIMessage } from 'ai'
import { nanoid } from 'nanoid'
import { toast } from 'sonner'
import { cancelTurn, generateAiConversationTitle, getAiMessages, updateConversationKnowledge } from '@/app/ai/api'
import { ApiError } from '@/lib/request'
import type { KnowledgeScope } from '@/app/ai/knowledge/types'
import { DEFAULT_CONVERSATION_NAME, type ChatDraft } from '@/app/ai/conversation'
import { useConversationStore } from '@/app/ai/store/conversation-store'
import { useInputStore } from '@/app/ai/store/input-store'
import { latestRequest } from '@/app/ai/hooks/latest-request'
import { createChatTransport } from './transport'
import {
  canStopLocally,
  waitingTurn,
  shouldTitleAfterReload,
  watchRecordedTurn,
  type KnowledgeStage,
  isScopeConflict,
  prepareScopeUpdate,
  prepareTurn,
  replayMessages,
  interruptedTurn,
  type ChatMetadata
} from '@/app/ai/context/chat-state'

async function generateTitle(id: string, accountId?: string) {
  try {
    const { data } = await generateAiConversationTitle(id)
    const store = useConversationStore.getState()
    if (accountId === store.accountId && data) {
      store.renameConversation(id, data.name, DEFAULT_CONVERSATION_NAME)
    }
  } catch (error) {
    if (accountId !== useConversationStore.getState().accountId) return
    toast.error(error instanceof ApiError && error.code === 429 ? error.message : '自动生成标题失败')
  }
}

function createChat(conversationId: string, onStage: (stage?: KnowledgeStage) => void) {
  return new Chat<UIMessage>({
    id: conversationId,
    transport: createChatTransport((active) => onStage(active ? 'uploading' : undefined)),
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
  const [error, setError] = useState<Error>()
  const [unavailable, setUnavailable] = useState(false)
  const [pendingScope, setPendingScope] = useState<KnowledgeScope>()
  const saving = !!pendingScope
  const [cancelling, setCancelling] = useState(false)
  const [requests] = useState(latestRequest)
  const activeTurn = useRef<string | null>(null)
  const stopping = useRef<ReturnType<typeof cancelTurn> | null>(null)

  const reload = useCallback(async () => {
    const current = requests.start()
    setLoading(true)
    setError(undefined)
    try {
      const { data } = await getAiMessages(id)
      if (!current() || data.userId !== useConversationStore.getState().accountId) return
      const { messages, ...conversation } = data
      if (shouldTitleAfterReload(conversation.name, chat.messages, messages[0])) void generateTitle(id, data.userId)
      setMessages(replayMessages(messages))
      useConversationStore.getState().setCurrentConversation(conversation)
      setScope(conversation)
    } catch (error) {
      if (!current()) return
      if (error instanceof ApiError && error.statusCode === 404) setUnavailable(true)
      else setError(error instanceof Error ? error : new Error('获取对话失败'))
    } finally {
      if (current()) setLoading(false)
    }
  }, [chat, setMessages, id, requests])

  const { turnId: recovering, deadline } = waitingTurn(messages) ?? {}
  useEffect(() => {
    if (!recovering || deadline === undefined || loading || error || unavailable || cancelling) return
    return watchRecordedTurn({ id, turnId: recovering }, deadline, (result) => {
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
    })
  }, [id, recovering, deadline, loading, error, unavailable, cancelling, reload, setMessages])

  const send = useCallback(
    async (draft: ChatDraft, range: KnowledgeScope) => {
      if (activeTurn.current) throw new Error('请等待本轮回答结束')
      // 首次上传失败会移除未提交的消息，修正后重发仍是首问。
      const first = chat.messages.length === 0
      const input = useInputStore.getState()
      const { accountId, keepFailedDraft } = useConversationStore.getState()
      const { parts, body } = prepareTurn(draft, range)
      const turnId = nanoid()
      activeTurn.current = turnId
      const current = requests.start()
      input.setInputText(id, '')
      try {
        await chat.sendMessage({ id: turnId, role: 'user', parts }, { body })
        if (chat.error) throw chat.error
      } catch (error) {
        // 提前停止时 POST 的 409 可能先于取消确认返回，不将主动停止当成发送冲突。
        if (stopping.current) await stopping.current.catch(() => undefined)
        if (activeTurn.current !== turnId || accountId !== useConversationStore.getState().accountId) return
        const unsent = chat.lastMessage?.id === turnId
        if (unsent && accountId) {
          // 附件不能只留在即将卸载的输入框里。已有新输入时也由用户决定是否合并。
          if (current() && !draft.files.length && !useInputStore.getState().drafts[id]) {
            input.setInputText(id, draft.text)
          } else {
            keepFailedDraft(accountId, id, turnId, draft)
          }
        }
        if (!current()) return
        if (unsent) {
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
        // 未提交的文件已随失败草稿暂存，让输入框释放原来的附件，避免恢复时重复添加。
        if (!unsent) throw error
      } finally {
        if (activeTurn.current === turnId) activeTurn.current = null
        // 停止或失败时首问也可能已落库。服务端只根据首轮记录决定跳过、截取或调用标题模型。
        if (first && accountId === useConversationStore.getState().accountId) void generateTitle(id, accountId)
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
      void send(first.message, first.scope).catch(() => {})
    })
    return requests.invalidate
  }, [id, reload, send, requests])

  async function changeScope(next: KnowledgeScope) {
    if (!scope || loading || saving || recovering || activeTurn.current) return
    const update = prepareScopeUpdate(scope, next.baseId)
    if (!update) {
      if (scope.baseName !== next.baseName) setScope(next)
      return
    }
    const current = requests.start()
    setPendingScope(next)
    try {
      const { data } = await updateConversationKnowledge(id, update)
      if (current()) setScope(data)
    } catch (error) {
      if (!current()) return
      if (error instanceof ApiError && error.statusCode === 409) {
        toast.warning('会话选库已更新，请重新确认')
        await reload()
        return
      }
      toast.error(error instanceof Error ? error.message : '选库失败，请重试')
      if (error instanceof ApiError && error.statusCode === 404) await reload()
    } finally {
      setPendingScope(undefined)
    }
  }

  async function stop() {
    const turnId = activeTurn.current ?? recovering
    if (!turnId || cancelling || stopping.current) return
    const current = requests.capture()
    setCancelling(true)
    try {
      stopping.current = cancelTurn({ id, turnId })
      let result
      try {
        const { data } = await stopping.current
        result = data.status
      } catch (error) {
        const sending = activeTurn.current === turnId && (chat.status === 'submitted' || chat.status === 'streaming')
        if (!canStopLocally(error, scope, sending)) throw error
        result = 'local'
      }
      if (!current()) return
      if (result !== 'completed' && result !== 'failed' && result !== 'cancelled' && result !== 'local')
        throw new Error('未能确认停止状态，请重试')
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
    status: recovering ? ('submitted' as const) : status,
    stage,
    scope: pendingScope ?? scope,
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
