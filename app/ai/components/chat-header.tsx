import { useParams } from 'next/navigation'
import { Brand } from '@/components/brand'
import { useConversationStore } from '../store/conversation-store'
import { ConversationOperations } from './layout-sidebar/conversation/operations'

export function ChatHeader() {
  const { id } = useParams()
  const current = useConversationStore((state) =>
    state.currentConversation?.id === id
      ? state.currentConversation
      : state.conversationList.find((item) => item.id === id)
  )

  if (!id) return null

  return (
    <header className="flex h-15 shrink-0 items-center justify-between gap-3 border-b px-6">
      {current ? (
        <h1 className="min-w-0 truncate font-serif text-lg font-semibold" title={current.name}>
          {current.name}
        </h1>
      ) : (
        <Brand className="text-2xl" />
      )}
      {current && <ConversationOperations key={current.id} conversation={current} />}
    </header>
  )
}
