import type { ConversationListItem } from '@/app/ai/conversation'
import { cn } from '@/lib/utils'
import { useOperations } from './use-operations'
import { ConversationOperations } from './operations'

interface ConversationItemProps {
  item: ConversationListItem
  isActive: boolean
}

export const ConversationItem = ({ item, isActive }: ConversationItemProps) => {
  const { switchConversation } = useOperations()

  return (
    <div
      className={cn(
        'group flex items-center rounded-md text-sm transition-colors',
        isActive ? 'bg-accent font-medium' : 'text-secondary-foreground hover:bg-gold/7'
      )}
    >
      <button
        type="button"
        className="flex h-10 min-w-0 flex-1 items-center rounded-md pl-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        aria-current={isActive ? 'page' : undefined}
        title={item.name}
        onClick={() => switchConversation(item.id)}
      >
        <span className="truncate">{item.name}</span>
      </button>
      <ConversationOperations
        conversation={item}
        className={
          isActive
            ? 'text-gold'
            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-popup-open:opacity-100'
        }
      />
    </div>
  )
}
