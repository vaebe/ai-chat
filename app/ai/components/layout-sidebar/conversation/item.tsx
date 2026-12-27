import { useState, useEffect } from 'react'
import type { AiConversation } from '@/types/ai'
import { useOperations } from './use-operations'
import { ConversationOperations } from './operations'

interface ConversationItemProps {
  item: AiConversation
  isActive: boolean
}

export const ConversationItem = ({ item, isActive }: ConversationItemProps) => {
  const { switchConversation } = useOperations()
  const [menuState, setMenuState] = useState<'closed' | 'open' | 'closing'>('closed')

  useEffect(() => {
    if (menuState !== 'closing') return
    const timer = setTimeout(() => setMenuState('closed'), 100)
    return () => clearTimeout(timer)
  }, [menuState])

  return (
    <div
      className={`group flex items-center justify-between box-border p-2 text-sm cursor-pointer rounded-md dark:text-white hover:bg-black/10 dark:hover:bg-white/10 
        ${isActive ? 'bg-black/10 dark:bg-white/10' : ''}`}
    >
      <p className="truncate flex-1" onClick={() => switchConversation(item.id)}>
        {item.name}
      </p>
      <ConversationOperations
        conversation={item}
        className={menuState === 'closed' ? 'hidden group-hover:block' : 'block'}
        onMenuOpenChange={(open) => setMenuState(open ? 'open' : 'closing')}
      />
    </div>
  )
}
