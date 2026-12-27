'use client'

import { useEffect } from 'react'
import { toast } from 'sonner'
import { getAiGatewayModels } from '@/lib/utils'
import { ChatHeader } from './components/chat-header'
import { LayoutSidebar } from './components/layout-sidebar'
import { useInputStore } from './store/input-store'

export default function AiLayout({ children }: { children: React.ReactNode }) {
  const setModels = useInputStore((state) => state.setModels)

  useEffect(() => {
    const controller = new AbortController()
    getAiGatewayModels(controller.signal)
      .then(setModels)
      .catch(() => {
        if (!controller.signal.aborted) toast.error('模型列表加载失败，已保留当前列表')
      })

    return () => controller.abort()
  }, [setModels])

  return (
    <div className="flex h-screen overflow-hidden">
      <LayoutSidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        <ChatHeader />
        {children}
      </main>
    </div>
  )
}
