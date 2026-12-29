'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { useAuth } from '@clerk/nextjs'
import { Loading } from '@/components/loading'
import { toast } from 'sonner'
import { ChatHeader } from '@/app/ai/components/chat-header'
import { LayoutSidebar } from '@/app/ai/components/layout-sidebar'
import { stopImports } from '@/app/ai/knowledge/import/import-session'
import { ImportProgress } from '@/app/ai/knowledge/import/import-progress'
import KnowledgeLoading from '@/app/ai/knowledge/loading'
import { useInputStore, type ChatModel } from '@/app/ai/store/input-store'
import { useConversationStore } from '@/app/ai/store/conversation-store'

async function getAiGatewayModels(signal: AbortSignal): Promise<ChatModel[]> {
  const response = await fetch('/api/models', { signal })
  if (!response.ok) throw new Error(`获取模型列表失败 (HTTP ${response.status})`)

  const { models }: { models: ChatModel[] } = await response.json()
  if (!Array.isArray(models) || !models.length) throw new Error('没有可用的模型')

  return models.map((model) => ({
    ...model,
    specification: {
      ...model.specification,
      apiProvider: model.specification.provider,
      provider: (model.specification.modelId || model.id).split('/')[0]?.toLowerCase() || ''
    }
  }))
}

export default function AiLayout({ children }: { children: React.ReactNode }) {
  const setModels = useInputStore((state) => state.setModels)
  const { userId, isLoaded } = useAuth()
  const accountId = useConversationStore((state) => state.accountId)
  const inLibrary = usePathname().startsWith('/ai/knowledge')

  // 切换账号时先卸载原文预览，再清空对话和私有草稿。
  useEffect(() => {
    if (!isLoaded || accountId === (userId ?? undefined)) return
    useConversationStore.getState().resetConversationState(userId ?? undefined)
    useInputStore.setState({ drafts: {}, draftScopes: {}, webSearchEnabled: false })
  }, [isLoaded, userId, accountId])

  useEffect(() => {
    const controller = new AbortController()
    getAiGatewayModels(controller.signal)
      .then(setModels)
      .catch(() => {
        if (!controller.signal.aborted) toast.error('模型列表加载失败，已保留当前列表')
      })

    return () => controller.abort()
  }, [setModels])

  const pending = !isLoaded || !userId || accountId !== userId
  useEffect(() => {
    if (!pending && userId) return stopImports
  }, [pending, userId])

  if (pending && !inLibrary) return <Loading text="加载中…" className="h-screen" />
  return (
    <div className="flex h-screen overflow-hidden">
      <LayoutSidebar pending={pending} />
      <main className="flex min-w-0 flex-1 flex-col">
        {!pending && <ChatHeader />}
        {pending ? <KnowledgeLoading /> : children}
      </main>
      {!pending && <ImportProgress key={userId} />}
    </div>
  )
}
